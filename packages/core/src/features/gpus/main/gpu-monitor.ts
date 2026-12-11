/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { historyRangeOf } from "../../control-plane/main/sources/source-runner";
import { busyPercent, fbTotalOf, gpuMetricIds } from "../common/catalog";
import { presentFamily } from "../common/promql";
import { missingMetricsOf, podMappingOf } from "../common/readings";
import { exporterSourceState } from "./exporter-source";
import { PrometheusUnavailableError } from "./prometheus-source";

import type { GpuMetricId } from "../common/catalog";
import type { PrometheusGpuSchema } from "../common/promql";
import type { GpuReading } from "../common/readings";
import type {
  GpuChart,
  GpuFleet,
  GpuIdleSettings,
  GpuPoint,
  GpuRange,
  GpuScope,
  GpuSignals,
  GpuSourceId,
  GpuSourceState,
  GpuUnavailable,
  GpuView,
  GpuViewRequest,
} from "../common/view";
import type { ExporterGpuSource, ExporterRound } from "./exporter-source";
import type { PrometheusGpuSource } from "./prometheus-source";

/** Prometheus is usually scraped every 15 to 30 seconds: asking more often gives the same values. */
export const prometheusIntervalSeconds = 30;
export const exporterIntervalSeconds = 15;
/** A range's charts are read again no sooner than this. */
export const historyRefreshMs = 5 * 60_000;
/** The checks' answers are read again no sooner than this. */
export const signalsTtlMs = 5 * 60_000;
/** A node's last reading counts for the fleet, the checks and the AI tool this long. */
export const readingTtlMs = 10 * 60_000;
/** Live series are kept for the GPUs in view only, this many at most, over this long. */
export const maxTrackedGpus = 200;
export const liveSeriesMs = 15 * 60_000;
const maxLivePoints = 90;

export interface GpuMonitorDependencies {
  readonly prometheus: PrometheusGpuSource;
  readonly exporters: ExporterGpuSource;
  readonly now: () => number;
}

interface NodeReadings {
  readonly at: number;
  readonly source: GpuSourceId;
  readonly readings: readonly GpuReading[];
}

interface LiveRound {
  readonly at: number;
  readonly durationMs: number;
  readonly unavailable?: GpuUnavailable;
}

interface Ring {
  busy: GpuPoint[];
  fbUsed: GpuPoint[];
}

const stretched = (baseSeconds: number, durationMs: number) =>
  durationMs > (baseSeconds * 1000) / 3 ? Math.max(baseSeconds, Math.ceil((3 * durationMs) / 1000)) : baseSeconds;

const percentile = (sorted: readonly number[], fraction: number) =>
  sorted.length === 0 ? undefined : sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];

/** The fleet's tiles from what the exporters gave, when there is no Prometheus to aggregate. */
export const fleetOfReadings = (entries: readonly NodeReadings[], at: number): GpuFleet => {
  const readings = entries.flatMap(({ readings: each }) => each);
  const busy = readings.flatMap(({ values }) => {
    const value = busyPercent(values);

    return value === undefined ? [] : [value];
  });
  const sum = (values: readonly (number | undefined)[]) => {
    const defined = values.filter((value): value is number => value !== undefined);

    return defined.length > 0 ? defined.reduce((total, value) => total + value, 0) : undefined;
  };
  const temps = readings.flatMap(({ values }) => (values.temp === undefined ? [] : [values.temp]));
  const sorted = busy.toSorted((left, right) => left - right);
  const busyAvg = sum(busy) === undefined ? undefined : sum(busy)! / busy.length;
  const fbUsed = sum(readings.map(({ values }) => values.fbUsed));
  const fbTotal = sum(readings.map(({ values }) => fbTotalOf(values)));
  const power = sum(readings.map(({ values }) => values.power));
  const busyP95 = percentile(sorted, 0.95);

  return {
    source: "exporters",
    gpus: readings.length,
    ...(busyAvg !== undefined ? { busyAvg } : {}),
    ...(busyP95 !== undefined ? { busyP95 } : {}),
    ...(fbUsed !== undefined ? { fbUsed } : {}),
    ...(fbTotal !== undefined ? { fbTotal } : {}),
    ...(temps.length > 0 ? { tempMax: Math.max(...temps) } : {}),
    ...(power !== undefined ? { power } : {}),
    nodesSampled: entries.length,
    at,
  };
};

/**
 * The GPU metrics of one cluster. Nothing runs on a timer: each request of a visible page or
 * section reads what is due and answers from what was read, so reading stops with the requests.
 * A read in flight is never started twice, and a slow source's interval stretches to three times
 * its duration.
 */
export class GpuMonitor {
  lastUsedAt: number;

  private readonly byNode = new Map<string, NodeReadings>();
  private readonly rings = new Map<string, Ring>();
  private readonly abort = new AbortController();
  private prometheusRound?: LiveRound;
  private prometheusInFlight?: Promise<void>;
  private prometheusFleet?: GpuFleet;
  private exporterRound?: ExporterRound;
  private exporterInFlight?: Promise<void>;
  private history?: {
    readonly key: string;
    readonly at: number;
    readonly charts: Promise<GpuChart[] | GpuUnavailable>;
  };
  private signalsEntry?: { readonly key: string; readonly at: number; readonly signals: Promise<GpuSignals> };
  private disposed = false;

  constructor(private readonly dependencies: GpuMonitorDependencies) {
    this.lastUsedAt = dependencies.now();
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.byNode.clear();
    this.rings.clear();
  }

  async view(request: GpuViewRequest): Promise<GpuView> {
    const { now, prometheus } = this.dependencies;

    this.lastUsedAt = now();

    const schema = await prometheus.schema();
    const prometheusSchema = "reason" in schema ? undefined : schema;
    const liveSource: GpuSourceId | undefined =
      prometheusSchema && !request.preferExporters
        ? "prometheus"
        : request.exporters.length > 0 || (request.sweep?.length ?? 0) > 0
          ? "exporters"
          : undefined;
    const sampling: Promise<void>[] = [];

    if (liveSource === "prometheus" && prometheusSchema) {
      sampling.push(this.samplePrometheus(prometheusSchema, request.nodes));
    } else if (liveSource === "exporters") {
      sampling.push(this.sampleExporters(request));
    }

    // The first view of nodes waits for their values; later ones answer at once and pick up the read next time.
    const unseen =
      liveSource === "prometheus"
        ? request.nodes.some((node) => !this.byNode.has(node))
        : request.exporters.some(({ node }) => !this.byNode.has(node));

    if (unseen) {
      await Promise.all(sampling);
    }

    const charts =
      request.range !== "live" && prometheusSchema
        ? await this.historyOf(prometheusSchema, request.range, request.scope, request.nodes)
        : [];
    const readings = this.readingsOf(request.nodes);

    this.track(request.nodes);

    return {
      at: now(),
      range: request.range,
      ...(liveSource ? { liveSource } : {}),
      sources: [this.prometheusState(schema, liveSource), this.exportersState(request, liveSource)],
      intervalSeconds: liveSource ? this.intervalOf(liveSource) : prometheusIntervalSeconds,
      readings,
      ...this.fleetOf(liveSource),
      live: Object.fromEntries(
        readings.flatMap(({ key }) => {
          const ring = this.rings.get(key);

          return ring ? [[key, { busy: ring.busy, fbUsed: ring.fbUsed }]] : [];
        }),
      ),
      charts: Array.isArray(charts) ? charts : [],
      ...(request.range === "live"
        ? {}
        : !prometheusSchema
          ? { historyNote: "Ranges come from the cluster's Prometheus, and it has no GPU metrics." }
          : !Array.isArray(charts)
            ? { historyNote: charts.message }
            : {}),
      missing: this.missingOf(liveSource, prometheusSchema),
      ...(readings.length > 0 ? { podMapping: podMappingOf(readings) } : {}),
    };
  }

  private intervalOf(source: GpuSourceId) {
    return source === "prometheus"
      ? stretched(prometheusIntervalSeconds, this.prometheusRound?.durationMs ?? 0)
      : stretched(exporterIntervalSeconds, this.exporterRound?.durationMs ?? 0);
  }

  private isDue(round: { at: number } | undefined, source: GpuSourceId) {
    return !round || this.dependencies.now() - round.at >= this.intervalOf(source) * 1000;
  }

  private samplePrometheus(schema: PrometheusGpuSchema, nodes: readonly string[]): Promise<void> {
    const { now, prometheus } = this.dependencies;
    const unseen = nodes.filter((node) => !this.byNode.has(node));

    if (this.prometheusInFlight) return this.prometheusInFlight;
    if (!this.isDue(this.prometheusRound, "prometheus") && unseen.length === 0) return Promise.resolve();

    const started = now();

    this.prometheusInFlight = Promise.all([prometheus.live(schema, nodes), prometheus.fleet(schema)])
      .then(([readings, fleet]) => {
        if (this.disposed) return;

        const at = now();

        this.store("prometheus", nodes, readings, at);
        this.prometheusFleet = fleet;
        this.prometheusRound = { at, durationMs: at - started };
      })
      .catch((error) => {
        this.prometheusRound = {
          at: now(),
          durationMs: now() - started,
          unavailable:
            error instanceof PrometheusUnavailableError
              ? error.unavailable
              : { reason: "unreachable", message: String(error) },
        };
      })
      .finally(() => {
        this.prometheusInFlight = undefined;
      });

    return this.prometheusInFlight;
  }

  private sampleExporters(request: GpuViewRequest): Promise<void> {
    const { exporters } = this.dependencies;
    const targets = [...request.exporters, ...(request.sweep ?? [])].filter(
      (target, index, all) =>
        all.findIndex((other) => other.pod === target.pod && other.namespace === target.namespace) === index,
    );
    const unseen = request.exporters.some(({ node }) => !this.byNode.has(node));

    if (this.exporterInFlight) return this.exporterInFlight;
    if ((!this.isDue(this.exporterRound, "exporters") && !unseen) || targets.length === 0) return Promise.resolve();

    this.exporterInFlight = exporters
      .round(targets, this.abort.signal)
      .then((round) => {
        if (this.disposed) return;

        for (const read of round.reads) {
          if (read.readings) this.store("exporters", [read.target.node], read.readings, read.at);
        }

        this.exporterRound = round;
      })
      .finally(() => {
        this.exporterInFlight = undefined;
      });

    return this.exporterInFlight;
  }

  /** Keeps each node's readings, and appends to the live series of the GPUs in view. */
  private store(source: GpuSourceId, nodes: readonly string[], readings: readonly GpuReading[], at: number) {
    const byNode = new Map<string, GpuReading[]>(nodes.map((node) => [node, []]));

    for (const reading of readings) {
      const node = reading.node ?? nodes[0];

      if (node !== undefined) byNode.set(node, [...(byNode.get(node) ?? []), reading]);
    }

    for (const [node, each] of byNode) {
      this.byNode.set(node, { at, source, readings: each });

      for (const reading of each) {
        const ring = this.rings.get(reading.key);

        if (ring) {
          const busy = busyPercent(reading.values);

          if (busy !== undefined) ring.busy.push([at, busy]);
          if (reading.values.fbUsed !== undefined) ring.fbUsed.push([at, reading.values.fbUsed]);

          for (const points of [ring.busy, ring.fbUsed]) {
            while (points.length > maxLivePoints || (points.length > 0 && at - points[0][0] > liveSeriesMs))
              points.shift();
          }
        }
      }
    }

    for (const [node, entry] of this.byNode) {
      if (at - entry.at > readingTtlMs) this.byNode.delete(node);
    }
  }

  /** Live series for the GPUs of the nodes in view: the most recent ones kept, at most `maxTrackedGpus`. */
  private track(nodes: readonly string[]) {
    for (const reading of this.readingsOf(nodes)) {
      const ring = this.rings.get(reading.key) ?? { busy: [], fbUsed: [] };

      // Moved to the end: the first entries are the ones not in view for the longest.
      this.rings.delete(reading.key);
      this.rings.set(reading.key, ring);

      if (ring.busy.length === 0 && ring.fbUsed.length === 0) {
        const busy = busyPercent(reading.values);

        if (busy !== undefined) ring.busy.push([reading.at, busy]);
        if (reading.values.fbUsed !== undefined) ring.fbUsed.push([reading.at, reading.values.fbUsed]);
      }
    }

    for (const key of this.rings.keys()) {
      if (this.rings.size <= maxTrackedGpus) break;

      this.rings.delete(key);
    }
  }

  private readingsOf(nodes: readonly string[]): GpuReading[] {
    return nodes.flatMap((node) => this.byNode.get(node)?.readings ?? []);
  }

  /** Every recent reading, of every node: for the AI tool and the checks without Prometheus. */
  recentReadings(): GpuReading[] {
    const now = this.dependencies.now();

    return [...this.byNode.values()].filter(({ at }) => now - at <= readingTtlMs).flatMap(({ readings }) => readings);
  }

  private fleetOf(liveSource: GpuSourceId | undefined): { fleet?: GpuFleet } {
    if (liveSource === "prometheus") {
      return this.prometheusFleet ? { fleet: this.prometheusFleet } : {};
    }

    if (liveSource === "exporters") {
      const now = this.dependencies.now();
      const entries = [...this.byNode.values()].filter(
        ({ at, source }) => source === "exporters" && now - at <= readingTtlMs,
      );

      return entries.length > 0 ? { fleet: fleetOfReadings(entries, now) } : {};
    }

    return {};
  }

  private missingOf(liveSource: GpuSourceId | undefined, schema: PrometheusGpuSchema | undefined): GpuMetricId[] {
    if (liveSource === "prometheus" && schema) {
      return gpuMetricIds.filter((id) => !presentFamily(schema, id));
    }

    if (liveSource === "exporters") {
      const readings = this.recentReadings();

      return readings.length > 0 ? missingMetricsOf(readings) : [];
    }

    return [];
  }

  private prometheusState(
    schema: PrometheusGpuSchema | GpuUnavailable,
    liveSource: GpuSourceId | undefined,
  ): GpuSourceState {
    if ("reason" in schema) {
      return { id: "prometheus", state: "unavailable", unavailable: schema };
    }

    const round = this.prometheusRound;

    if (liveSource !== "prometheus") {
      return {
        id: "prometheus",
        state: "idle",
        unavailable: {
          reason: "not-needed",
          message: "Live values come from the exporters; Prometheus gives the ranges.",
        },
      };
    }

    if (!round) return { id: "prometheus", state: "pending" };

    return round.unavailable
      ? { id: "prometheus", state: "unavailable", unavailable: round.unavailable, lastSampleAt: round.at }
      : {
          id: "prometheus",
          state: "available",
          lastSampleAt: round.at,
          durationMs: round.durationMs,
          intervalSeconds: this.intervalOf("prometheus"),
        };
  }

  private exportersState(request: GpuViewRequest, liveSource: GpuSourceId | undefined): GpuSourceState {
    const asked = request.exporters.length + (request.sweep?.length ?? 0);

    if (liveSource === "prometheus") {
      return asked > 0
        ? {
            id: "exporters",
            state: "idle",
            unavailable: {
              reason: "not-needed",
              message: "Prometheus has the GPU metrics: the exporters are read only when Live is pinned to them.",
            },
          }
        : {
            id: "exporters",
            state: "idle",
            unavailable: { reason: "no-exporter", message: "No exporter pod runs on the GPU nodes in view." },
          };
    }

    return exporterSourceState(this.exporterRound, this.intervalOf("exporters"), asked);
  }

  private historyOf(
    schema: PrometheusGpuSchema,
    range: Exclude<GpuRange, "live">,
    scope: GpuScope | undefined,
    nodes: readonly string[],
  ): Promise<GpuChart[] | GpuUnavailable> {
    const { now, prometheus } = this.dependencies;
    const key = JSON.stringify([range, scope ?? null, scope?.node ? nodes : null]);
    const known = this.history;

    if (known && known.key === key && now() - known.at < historyRefreshMs) {
      return known.charts;
    }

    const window = historyRangeOf(range, now());
    // A node's series may be labelled with its exporter pod's name: the request's node values carry both.
    const charts = prometheus
      .history(schema, window, scope?.pod ? { pod: scope.pod } : scope?.node ? { node: nodes } : undefined)
      .catch(
        (error): GpuUnavailable =>
          error instanceof PrometheusUnavailableError
            ? error.unavailable
            : { reason: "unreachable", message: String(error) },
      );

    this.history = { key, at: now(), charts };

    return charts;
  }

  /** What the checks read, at most every five minutes whatever the number of windows asking. */
  signals(settings: GpuIdleSettings): Promise<GpuSignals> {
    const { now } = this.dependencies;
    const key = JSON.stringify(settings);
    const known = this.signalsEntry;

    this.lastUsedAt = now();

    if (known && known.key === key && now() - known.at < signalsTtlMs) {
      return known.signals;
    }

    const signals = this.readSignals(settings);

    this.signalsEntry = { key, at: now(), signals };

    return signals;
  }

  private async readSignals(settings: GpuIdleSettings): Promise<GpuSignals> {
    const { now, prometheus } = this.dependencies;
    const schema = await prometheus.schema();

    if (!("reason" in schema)) {
      try {
        return await prometheus.signals(schema, settings);
      } catch (error) {
        const unavailable =
          error instanceof PrometheusUnavailableError
            ? error.unavailable
            : ({ reason: "unreachable", message: String(error) } as const);

        return this.signalsOfReadings(settings, unavailable, now());
      }
    }

    return this.signalsOfReadings(settings, schema, now());
  }

  /**
   * Without Prometheus, what the exporters last gave, while it is recent: XID and memory errors are
   * current values; idle GPUs and throttling need a window, which only Prometheus keeps.
   */
  private signalsOfReadings(settings: GpuIdleSettings, unavailable: GpuUnavailable, at: number): GpuSignals {
    const readings = this.recentReadings().filter(({ values }) => Object.keys(values).length > 0);

    if (readings.length === 0) {
      return { at, unavailable, notCollected: ["idle", "xid", "memory", "throttle"], idleSettings: settings };
    }

    const gpuOf = (reading: GpuReading) => ({
      ...(reading.node ? { node: reading.node } : {}),
      ...(reading.uuid ? { uuid: reading.uuid } : {}),
      ...(reading.index ? { index: reading.index } : {}),
      ...(reading.mig ? { mig: reading.mig.instance } : {}),
      pods: reading.pods,
    });
    const has = (metric: GpuMetricId) => readings.some(({ values }) => values[metric] !== undefined);
    const memoryCollected = has("eccDbe") || has("rowRemapFailed") || has("retiredPending");

    return {
      at,
      source: "exporters",
      unavailable,
      xid: readings.flatMap((reading) =>
        (reading.values.xid ?? 0) > 0 ? [{ ...gpuOf(reading), xid: reading.values.xid! }] : [],
      ),
      ...(memoryCollected
        ? {
            memory: readings.flatMap((reading) =>
              (
                [
                  ["dbe", reading.values.eccDbe],
                  ["remap-failed", reading.values.rowRemapFailed],
                  ["retired-pending", reading.values.retiredPending],
                ] as const
              ).flatMap(([kind, value]) => ((value ?? 0) > 0 ? [{ ...gpuOf(reading), kind, value: value! }] : [])),
            ),
          }
        : {}),
      notCollected: ["idle", "throttle", ...(memoryCollected ? [] : (["memory"] as const))],
      idleSettings: settings,
    };
  }
}
