/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { derivePromValues, needsTwoSamples, promTargetsOf } from "../engine/derive";
import {
  failedResult,
  maxResponseBytes,
  requestTimeoutMs,
  totalOnly,
  unavailableFromStatus,
  unreachable,
} from "./source-runner";

import type { CatalogId } from "../../common/catalog";
import type { PromMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { ReducedSample } from "../engine/reduction";
import type { MetricResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

/** Whether a family that the sample lacks counts as zero rather than missing. */
const countsZero = (mapping: PromMapping, sample: ReducedSample) =>
  mapping.zeroWhenAbsent === true ||
  (typeof mapping.zeroWhenAbsent === "string" &&
    Object.values(sample.families).some(({ family }) => family === mapping.zeroWhenAbsent));

/**
 * The Prometheus text format first, but anything else the server offers rather than a 406: the
 * aggregated API that serves EKS's scheduler and controller-manager metrics negotiates like any
 * Kubernetes API and refuses a request that accepts only `text/plain;version=0.0.4`.
 */
export const prometheusAccept = "text/plain;version=0.0.4;q=1, text/plain;q=0.9, */*;q=0.1";

/** For a server that still answers 406: whatever it serves, parsed by its content. */
export const anyAccept = "*/*";

/** A sample older than this is no base for a rate: the replica was probably gone in between. */
const maxSampleGapMs = 5 * 60_000;

/** API servers remembered at once; a control plane has a handful. */
const maxReplicas = 8;

/**
 * Prometheus text from a path of the Kubernetes API, parsed off the main thread. A control plane
 * has several API servers behind one address, so rates and quantiles come only from two samples of
 * the same one, told apart by its `process_start_time_seconds`; a counter that went down is a restart.
 */
export class PrometheusSourceRunner implements SourceRunner {
  private readonly targets;
  private readonly specs;
  private readonly replicas = new Map<number | "unknown", { readonly time: number; readonly sample: ReducedSample }>();

  constructor(private readonly source: SourceDefinition) {
    this.targets = promTargetsOf(source);
    this.specs = this.targets.map((target) => target.spec);
  }

  replicasSeen(): number {
    return this.replicas.size;
  }

  async run({ fetch, reduce, now, signal }: SourceContext): Promise<SourceResult> {
    const path = this.source.path ?? "/metrics";
    const started = now();
    let sample: ReducedSample;
    let time: number;

    try {
      let response = await fetch(path, { accept: prometheusAccept, signal, timeoutMs: requestTimeoutMs });

      if (response.status === 406) {
        await response.body?.cancel().catch(() => {});
        response = await fetch(path, { accept: anyAccept, signal, timeoutMs: requestTimeoutMs });
      }

      time = now();

      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});

        return failedResult(
          started,
          now(),
          unavailableFromStatus(this.source, path, response.status, response.statusText, now()),
        );
      }

      sample = await reduce(this.specs, response.body, { maxBytes: maxResponseBytes, signal });
    } catch (error) {
      return failedResult(started, now(), unreachable(error, now()));
    }

    const replica = sample.processStartTime ?? "unknown";
    const before = this.replicas.get(replica);
    const previous = before && time - before.time <= maxSampleGapMs ? before : undefined;
    const seconds = previous ? (time - previous.time) / 1000 : 0;
    const metrics = new Map<CatalogId, MetricResult>();
    const missing = new Map<CatalogId, Unavailable>();

    for (const target of this.targets) {
      const family = sample.families[target.spec.id];

      if (!family && countsZero(target.mapping, sample)) {
        metrics.set(target.catalogId, { values: target.mapping.derive === "quantile" ? new Map() : totalOnly(0) });
        continue;
      }

      if (!family) {
        missing.set(target.catalogId, {
          reason: "not-exposed",
          // One message for every family a source lacks, so that the page says it once.
          message: `Not among the metrics of ${path}.`,
        });
        continue;
      }

      if (needsTwoSamples(target.mapping) && !previous) {
        missing.set(target.catalogId, {
          reason: "sampling",
          message: "A rate needs a second sample of the same API server; it fills in at the next one.",
        });
        continue;
      }

      metrics.set(target.catalogId, {
        values: derivePromValues(target, family, previous?.sample.families[target.spec.id], seconds),
      });
    }

    this.remember(replica, time, sample);

    return {
      time,
      durationMs: now() - started,
      bytes: sample.bytes,
      metrics,
      missing,
      deprecated: sample.deprecated,
    };
  }

  private remember(replica: number | "unknown", time: number, sample: ReducedSample) {
    this.replicas.delete(replica);
    this.replicas.set(replica, { time, sample });

    for (const [key, entry] of this.replicas) {
      if (this.replicas.size <= maxReplicas && time - entry.time <= 3 * maxSampleGapMs) {
        break;
      }

      this.replicas.delete(key);
    }
  }
}
