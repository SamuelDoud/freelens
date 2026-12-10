/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { prometheusAccept } from "../../control-plane/main/sources/k8s-prometheus";
import { familyNamesOf } from "../common/exporters";
import { exporterProxyFix } from "../common/rbac";
import { labelNamesOf, readingsOf } from "../common/readings";

import type { ReduceStream } from "../../control-plane/main/engine/reduce-stream";
import type { ReducedSample, ReductionSpec } from "../../control-plane/main/engine/reduction";
import type { ClusterFetch } from "../../control-plane/main/sources/source-runner";
import type { GpuExporterDefinition, GpuFamily } from "../common/exporters";
import type { GpuReading, LabelledSample } from "../common/readings";
import type { GpuExporterTarget, GpuSourceState, GpuUnavailable } from "../common/view";

/** At most this many exporters are read in one round, and this many at once. */
export const maxExportersPerRound = 15;
export const exporterConcurrency = 4;
export const exporterTimeoutMs = 10_000;
/** An exporter's text past this size is given up on: a node's GPUs make a few hundred kilobytes. */
export const maxExporterBytes = 8 * 1024 * 1024;

export interface ExporterRead {
  readonly target: GpuExporterTarget;
  readonly at: number;
  readonly durationMs: number;
  readonly bytes?: number;
  readonly readings?: readonly GpuReading[];
  readonly unavailable?: GpuUnavailable;
}

export interface ExporterRound {
  readonly at: number;
  readonly durationMs: number;
  readonly reads: readonly ExporterRead[];
}

export interface ExporterSourceDependencies {
  readonly exporters: readonly GpuExporterDefinition[];
  readonly fetch: ClusterFetch;
  readonly reduce: ReduceStream;
  readonly now: () => number;
}

/** One spec per catalog metric that keeps every label of the exporter, so that each GPU and pod stays apart. */
export const reductionSpecsOf = (exporter: GpuExporterDefinition): ReductionSpec[] => {
  const labels = labelNamesOf(exporter);

  return Object.entries(exporter.metrics).map(([metric, families]) => ({
    id: metric,
    families: familyNamesOf(families as readonly GpuFamily[]),
    type: "gauge",
    dimensions: labels.map((label) => [label, [label]] as const),
    filter: [],
    aggregate: "max",
  }));
};

/** The labelled samples of a reduced exporter text; the totals the reducer adds are left out. */
export const samplesOfReduction = (sample: ReducedSample): LabelledSample[] =>
  Object.values(sample.families).flatMap(({ family, series }) =>
    Object.entries(series).flatMap(([key, { dimensions, value }]) =>
      key === "" ? [] : [{ name: family, labels: dimensions, value }],
    ),
  );

/**
 * Reads exporter pods through the API server's pod proxy, a few at a time, and parses their text
 * in the control plane's worker thread, keeping only the catalog's families.
 */
export class ExporterGpuSource {
  private readonly specs = new Map<string, ReductionSpec[]>();

  constructor(private readonly dependencies: ExporterSourceDependencies) {}

  async round(targets: readonly GpuExporterTarget[], signal: AbortSignal): Promise<ExporterRound> {
    const { now } = this.dependencies;
    const started = now();
    const queue = targets.slice(0, maxExportersPerRound);
    const reads: ExporterRead[] = [];

    const worker = async () => {
      for (let target = queue.shift(); target; target = queue.shift()) {
        if (signal.aborted) return;

        reads.push(await this.read(target, signal));
      }
    };

    await Promise.all(Array.from({ length: Math.min(exporterConcurrency, queue.length) }, worker));

    return { at: now(), durationMs: now() - started, reads };
  }

  private async read(target: GpuExporterTarget, signal: AbortSignal): Promise<ExporterRead> {
    const { fetch, reduce, now, exporters } = this.dependencies;
    const exporter = exporters.find(({ id }) => id === target.exporter);
    const started = now();
    const done = (rest: Partial<ExporterRead>): ExporterRead => ({
      target,
      at: now(),
      durationMs: now() - started,
      ...rest,
    });

    if (!exporter) {
      return done({
        unavailable: { reason: "no-exporter", message: `No mapping for the exporter ${target.exporter}.` },
      });
    }

    const path = `/api/v1/namespaces/${encodeURIComponent(target.namespace)}/pods/${encodeURIComponent(target.pod)}:${target.port}/proxy${exporter.path}`;

    try {
      const response = await fetch(path, { accept: prometheusAccept, signal, timeoutMs: exporterTimeoutMs });

      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});

        return done({ unavailable: this.unavailableOf(target, response.status, response.statusText) });
      }

      let specs = this.specs.get(exporter.id);

      if (!specs) {
        specs = reductionSpecsOf(exporter);
        this.specs.set(exporter.id, specs);
      }

      const sample = await reduce(specs, response.body, { maxBytes: maxExporterBytes, signal });
      const at = now();

      return done({
        bytes: sample.bytes,
        readings: readingsOf(exporter, samplesOfReduction(sample), at, {
          node: target.node,
          exporterPod: `${target.namespace}/${target.pod}`,
        }),
      });
    } catch (error) {
      return done({
        unavailable: {
          reason: "unreachable",
          message: `${target.namespace}/${target.pod}: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
    }
  }

  private unavailableOf(target: GpuExporterTarget, status: number, statusText: string): GpuUnavailable {
    if (status === 401 || status === 403) {
      return {
        reason: "forbidden",
        message: `The API server refused to proxy to the exporter pods of ${target.namespace}.`,
        fix: exporterProxyFix(target.namespace),
      };
    }

    return {
      reason: "unreachable",
      message:
        status === 502 || status === 503
          ? `The API server could not reach ${target.namespace}/${target.pod} on port ${target.port} (${status}). A private control plane may not reach pods on that port: use Prometheus instead.`
          : `${target.namespace}/${target.pod} answered ${status} ${statusText}.`,
    };
  }
}

/** The state of the exporters as a source, from the last round. */
export const exporterSourceState = (
  round: ExporterRound | undefined,
  intervalSeconds: number,
  asked: number,
): GpuSourceState => {
  if (!round) {
    return asked > 0
      ? { id: "exporters", state: "pending" }
      : {
          id: "exporters",
          state: "unavailable",
          unavailable: { reason: "no-exporter", message: "No exporter pod runs on the GPU nodes in view." },
        };
  }

  const read = round.reads.filter(({ readings }) => readings);
  const failed = round.reads.filter(({ unavailable }) => unavailable);
  const bytes = read.reduce((sum, each) => sum + (each.bytes ?? 0), 0);

  if (read.length === 0 && failed.length > 0) {
    // The most telling reason: a refusal says what to grant, which applies to every pod of the namespace.
    const worst = failed.find(({ unavailable }) => unavailable?.reason === "forbidden") ?? failed[0];

    return { id: "exporters", state: "unavailable", unavailable: worst.unavailable, lastSampleAt: round.at };
  }

  return {
    id: "exporters",
    state: read.length > 0 ? "available" : "pending",
    lastSampleAt: round.at,
    durationMs: round.durationMs,
    bytes,
    intervalSeconds,
    nodesRead: read.length,
    nodesAsked: round.reads.length,
    ...(failed.length > 0 ? { unavailable: failed[0].unavailable } : {}),
  };
};
