/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { throttleReasonsOf } from "../common/catalog";
import { firstLabel } from "../common/exporters";
import {
  fleetHistoryQuery,
  fleetQuery,
  idleQuery,
  labelsProbeQuery,
  liveQuery,
  memoryErrorsQuery,
  nodeLabelOf,
  presenceQuery,
  presentFamily,
  promString,
  scopeHistoryQuery,
  signalLimit,
  throttleQuery,
  xidQuery,
} from "../common/promql";
import { prometheusProxyFix } from "../common/rbac";
import { gpuKeyOf, readingsOf } from "../common/readings";

import type { GpuExporterDefinition } from "../common/exporters";
import type { PrometheusGpuSchema } from "../common/promql";
import type { GpuPodRef, GpuReading, LabelledSample } from "../common/readings";
import type {
  GpuChart,
  GpuFleet,
  GpuIdleSettings,
  GpuMemoryErrorKind,
  GpuSignalGpu,
  GpuSignals,
  GpuUnavailable,
} from "../common/view";

export interface PrometheusTarget {
  /** `<namespace>/services/<name>:<port>`, as the metrics feature finds it. */
  readonly path: string;
  /** The provider's options, such as the GKE cluster's name for a project-wide backend. */
  readonly queryOpts?: Readonly<Record<string, string>>;
}

export type PrometheusQuery = (
  query: string,
  endpoint: "query" | "query_range",
  range?: { readonly start: number; readonly end: number; readonly step: number },
) => Promise<unknown>;

export interface PrometheusSourceDependencies {
  readonly exporter: GpuExporterDefinition;
  /** Finds the cluster's Prometheus, as the metrics feature does; throws when there is none. */
  readonly target: () => Promise<PrometheusTarget>;
  readonly query: PrometheusQuery;
  readonly now: () => number;
}

interface PromSeries {
  readonly metric: Record<string, string>;
  readonly value?: readonly [number, string];
  readonly values?: readonly (readonly [number, string])[];
}

/** The schema is looked for again after this long, or sooner after a failure. */
const schemaTtlMs = 30 * 60_000;
const failedSchemaTtlMs = 60_000;
const queryTimeoutMs = 20_000;

/** The GKE provider's option that names the cluster in a project-wide Managed Prometheus. */
const gkeClusterNameOpt = "gkeClusterName";

const resultOf = (answer: unknown): PromSeries[] => {
  const data = (answer as { data?: { result?: unknown } } | undefined)?.data;

  return Array.isArray(data?.result) ? (data.result as PromSeries[]) : [];
};

const valueOf = (series: PromSeries): number => Number(series.value?.[1]);

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer from Prometheus in ${ms / 1000} s`)), ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { statusCode?: unknown } | undefined)?.statusCode;

  return typeof status === "number" ? status : undefined;
};

export class PrometheusUnavailableError extends Error {
  constructor(readonly unavailable: GpuUnavailable) {
    super(unavailable.message);
  }
}

/**
 * The GPU metrics of the cluster's own Prometheus, the one Cluster Settings → Metrics names or
 * auto-detection finds. One query learns which of the exporter's names it holds and which label
 * names the node, and every query after is built from that.
 */
export class PrometheusGpuSource {
  private schemaEntry?: { readonly at: number; readonly result: Promise<PrometheusGpuSchema | GpuUnavailable> };
  private target?: PrometheusTarget;

  constructor(private readonly dependencies: PrometheusSourceDependencies) {}

  /** The schema, or why there is none; a request at most every 30 minutes, or every minute after a failure. */
  schema(): Promise<PrometheusGpuSchema | GpuUnavailable> {
    const now = this.dependencies.now();
    const entry = this.schemaEntry;

    if (entry) {
      return entry.result.then((result) => {
        const ttl = "reason" in result ? failedSchemaTtlMs : schemaTtlMs;

        return now - entry.at < ttl || this.schemaEntry !== entry ? result : this.refreshSchema(now);
      });
    }

    return this.refreshSchema(now);
  }

  private refreshSchema(now: number) {
    const result = this.findSchema().catch((error) => this.unavailableOf(error));

    this.schemaEntry = { at: now, result };

    return result;
  }

  private async findSchema(): Promise<PrometheusGpuSchema | GpuUnavailable> {
    const { exporter } = this.dependencies;
    let target: PrometheusTarget;

    try {
      target = await this.dependencies.target();
    } catch {
      return {
        reason: "not-found",
        message:
          "No Prometheus was found for this cluster. Choose one in Cluster Settings → Metrics to get history, idle GPUs and throttling.",
      };
    }

    this.target = target;

    const clusterName = target.queryOpts?.[gkeClusterNameOpt];
    const matchers = clusterName ? [`cluster=${promString(clusterName)}`] : [];
    const present = new Set(
      resultOf(await this.ask(presenceQuery(exporter, matchers))).flatMap(({ metric }) =>
        metric.__name__ ? [metric.__name__] : [],
      ),
    );

    if (present.size === 0) {
      return {
        reason: "not-found",
        message: `The cluster's Prometheus has no metrics of the ${exporter.title}: it does not scrape it.`,
      };
    }

    const probe = presentFamily({ exporter, present, nodeLabel: "", matchers }, "util") ??
      presentFamily({ exporter, present, nodeLabel: "", matchers }, "fbUsed") ?? { name: [...present][0] };
    const probed = resultOf(await this.ask(labelsProbeQuery(probe.name, matchers))).map(({ metric }) => metric);

    return { exporter, present, nodeLabel: nodeLabelOf(exporter, probed), matchers };
  }

  private unavailableOf(error: unknown): GpuUnavailable {
    if (error instanceof PrometheusUnavailableError) return error.unavailable;

    const status = statusOf(error);
    const now = this.dependencies.now();

    if (status === 401 || status === 403) {
      const namespace = this.target?.path.split("/")[0];

      return {
        reason: "forbidden",
        message: "The API server refused the query through the Prometheus Service's proxy.",
        ...(namespace ? { fix: prometheusProxyFix(namespace) } : {}),
      };
    }

    return {
      reason: "unreachable",
      message: `The cluster's Prometheus did not answer: ${error instanceof Error ? error.message : String(error)}`,
      retryAt: now + failedSchemaTtlMs,
    };
  }

  private ask(query: string, range?: { start: number; end: number; step: number }): Promise<unknown> {
    return withTimeout(this.dependencies.query(query, range ? "query_range" : "query", range), queryTimeoutMs).catch(
      (error) => {
        throw new PrometheusUnavailableError(this.unavailableOf(error));
      },
    );
  }

  /** Every metric of the GPUs of the nodes, in one query. */
  async live(schema: PrometheusGpuSchema, nodeValues: readonly string[]): Promise<GpuReading[]> {
    if (nodeValues.length === 0) return [];

    const at = this.dependencies.now();
    const samples: LabelledSample[] = resultOf(await this.ask(liveQuery(schema, nodeValues))).map((series) => ({
      name: series.metric.__name__ ?? "",
      labels: series.metric,
      value: valueOf(series),
    }));

    return readingsOf(schema.exporter, samples, at);
  }

  /** The fleet's tiles, in one query. */
  async fleet(schema: PrometheusGpuSchema): Promise<GpuFleet | undefined> {
    const query = fleetQuery(schema);

    if (!query) return undefined;

    const values = Object.fromEntries(
      resultOf(await this.ask(query)).map((series) => [series.metric.m, valueOf(series)]),
    ) as Record<string, number>;
    const finite = (value: number | undefined) => (value !== undefined && Number.isFinite(value) ? value : undefined);

    return {
      source: "prometheus",
      gpus: finite(values.gpus) ?? 0,
      ...(finite(values.busyAvg) !== undefined ? { busyAvg: values.busyAvg } : {}),
      ...(finite(values.busyP95) !== undefined ? { busyP95: values.busyP95 } : {}),
      ...(finite(values.fbUsed) !== undefined ? { fbUsed: values.fbUsed } : {}),
      ...(finite(values.fbTotal) !== undefined ? { fbTotal: values.fbTotal } : {}),
      ...(finite(values.tempMax) !== undefined ? { tempMax: values.tempMax } : {}),
      ...(finite(values.power) !== undefined ? { power: values.power } : {}),
      at: this.dependencies.now(),
    };
  }

  /** The charts of a range: the fleet's, or those of a node's or a pod's GPUs. */
  async history(
    schema: PrometheusGpuSchema,
    window: { readonly startMs: number; readonly endMs: number; readonly stepSeconds: number },
    scope?: { readonly node?: readonly string[]; readonly pod?: { namespace: string; name: string } },
  ): Promise<GpuChart[]> {
    const scoped = scope?.node || scope?.pod;
    const query = scoped ? scopeHistoryQuery(schema, scope) : fleetHistoryQuery(schema);

    if (!query) return [];

    const series = resultOf(
      await this.ask(query, { start: window.startMs / 1000, end: window.endMs / 1000, step: window.stepSeconds }),
    );
    const pointsOf = (each: PromSeries) =>
      (each.values ?? []).flatMap(([time, value]) => {
        const number = Number(value);

        return Number.isFinite(number) ? [[time * 1000, number] as const] : [];
      });

    if (!scoped) {
      const byName = (name: string) => series.filter(({ metric }) => metric.m === name);
      const busy = [
        ...byName("busyAvg").map((each) => ({ label: "average", points: pointsOf(each) })),
        ...byName("busyP95").map((each) => ({ label: "p95", points: pointsOf(each) })),
      ];
      const memory = byName("memoryPercent").map((each) => ({ label: "used", points: pointsOf(each) }));

      return [
        { id: "fleet-busy", title: "Utilisation", unit: "percent", series: busy },
        { id: "fleet-memory", title: "Memory used", unit: "percent", series: memory },
      ];
    }

    const { labels } = schema.exporter;
    const labelOf = (metric: Record<string, string>) => {
      const index = firstLabel(metric, labels.index);
      const mig = firstLabel(metric, labels.migInstance);
      const node = scope?.pod ? metric[schema.nodeLabel] : undefined;

      return [node, index !== undefined ? `GPU ${index}` : firstLabel(metric, labels.uuid), mig && `MIG ${mig}`]
        .filter(Boolean)
        .join(" ");
    };
    const chart = (name: string, id: string, title: string, unit: GpuChart["unit"]): GpuChart => {
      const matching = series.filter(({ metric }) => metric.m === name);
      const shown = matching.slice(0, maxSeriesPerChart);

      return {
        id,
        title,
        unit,
        series: shown.map((each) => ({ label: labelOf(each.metric), points: pointsOf(each) })),
        ...(matching.length > shown.length ? { hidden: matching.length - shown.length } : {}),
      };
    };

    return [
      chart("busy", "scope-busy", "Utilisation", "percent"),
      chart("fbUsed", "scope-memory", "Memory used", "bytes"),
    ];
  }

  /** What the checks that need metrics read, one query per check. */
  async signals(schema: PrometheusGpuSchema, settings: GpuIdleSettings): Promise<GpuSignals> {
    const { exporter } = schema;
    const gpuOf = (metric: Record<string, string>): GpuSignalGpu => {
      const pod = firstLabel(metric, exporter.labels.pod);
      const namespace = firstLabel(metric, exporter.labels.namespace);
      const pods: GpuPodRef[] = pod && namespace ? [{ namespace, name: pod }] : [];
      const node = metric[schema.nodeLabel] || firstLabel(metric, exporter.labels.node);
      const uuid = firstLabel(metric, exporter.labels.uuid);
      const index = firstLabel(metric, exporter.labels.index);
      const mig = firstLabel(metric, exporter.labels.migInstance);

      return {
        ...(node ? { node } : {}),
        ...(uuid ? { uuid } : {}),
        ...(index ? { index } : {}),
        ...(mig ? { mig } : {}),
        pods,
      };
    };
    const notCollected: GpuSignals["notCollected"][number][] = [];
    let truncated = false;
    const run = async (query: string | undefined, kind: GpuSignals["notCollected"][number]) => {
      if (!query) {
        notCollected.push(kind);

        return undefined;
      }

      return resultOf(await this.ask(query));
    };

    const idleSeries = await run(idleQuery(schema, settings), "idle");
    const xidSeries = await run(xidQuery(schema), "xid");
    const memorySeries = await run(memoryErrorsQuery(schema), "memory");
    const throttleSeries = await run(throttleQuery(schema), "throttle");

    const idle = idleSeries && mergeByGpu(exporter, schema, idleSeries, gpuOf);
    const xid = xidSeries?.map((series) => ({ ...gpuOf(series.metric), xid: valueOf(series) }));
    const memory = memorySeries?.map((series) => ({
      ...gpuOf(series.metric),
      kind: series.metric.kind as GpuMemoryErrorKind,
      value: valueOf(series),
    }));
    const throttle = throttleSeries && throttledOf(exporter, schema, throttleSeries, gpuOf);

    for (const answer of [idleSeries, xidSeries, memorySeries]) {
      if (answer && answer.length >= signalLimit) truncated = true;
    }

    return {
      at: this.dependencies.now(),
      source: "prometheus",
      ...(idle ? { idle } : {}),
      ...(xid ? { xid } : {}),
      ...(memory ? { memory } : {}),
      ...(throttle ? { throttle } : {}),
      notCollected,
      ...(truncated ? { truncated } : {}),
      idleSettings: settings,
    };
  }
}

const maxSeriesPerChart = 20;

/** The idle answer has a series per GPU and pod for how busy it was, and one per GPU for its memory. */
const mergeByGpu = (
  exporter: GpuExporterDefinition,
  schema: PrometheusGpuSchema,
  series: readonly PromSeries[],
  gpuOf: (metric: Record<string, string>) => GpuSignalGpu,
) => {
  const byKey = new Map<string, GpuSignalGpu & { maxBusy: number; fbUsed?: number }>();
  const keyOf = (metric: Record<string, string>) => gpuKeyOf(exporter, metric, metric[schema.nodeLabel]);

  for (const each of series.filter(({ metric }) => metric.m === "busy")) {
    const key = keyOf(each.metric);
    const gpu = gpuOf(each.metric);
    const known = byKey.get(key);

    byKey.set(
      key,
      known
        ? { ...known, maxBusy: Math.max(known.maxBusy, valueOf(each)), pods: [...known.pods, ...gpu.pods] }
        : { ...gpu, maxBusy: valueOf(each) },
    );
  }

  for (const each of series.filter(({ metric }) => metric.m === "fbUsed")) {
    const known = byKey.get(keyOf(each.metric));

    if (known) known.fbUsed = valueOf(each);
  }

  return [...byKey.values()];
};

const throttledOf = (
  exporter: GpuExporterDefinition,
  schema: PrometheusGpuSchema,
  series: readonly PromSeries[],
  gpuOf: (metric: Record<string, string>) => GpuSignalGpu,
) => {
  const byKey = new Map<string, GpuSignalGpu & { reasons: string[]; share: number }>();

  for (const each of series) {
    const key = gpuKeyOf(exporter, each.metric, each.metric[schema.nodeLabel]);
    const entry = byKey.get(key) ?? { ...gpuOf(each.metric), reasons: [], share: 0 };

    switch (each.metric.m) {
      case "share":
        entry.share = Math.max(entry.share, valueOf(each));
        break;
      case "flags":
        entry.reasons = [...new Set([...entry.reasons, ...throttleReasonsOf(valueOf(each))])];
        break;
      case "thermalShare":
        entry.share = Math.max(entry.share, valueOf(each));
        entry.reasons = [...new Set([...entry.reasons, "thermal"])];
        break;
    }

    byKey.set(key, entry);
  }

  return [...byKey.values()].filter(({ share }) => share > 0);
};
