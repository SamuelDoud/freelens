/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalog, catalogEntry, clusterTextDimensions } from "../../common/catalog";
import { cloudHintOf } from "../../common/detection";
import { notPublishedOf } from "../../common/provider";
import { downsampleMinMax, pointsOf } from "./series-store";

import type { CatalogEntry, CatalogId, Dimension } from "../../common/catalog";
import type { Mapping, Unavailable, UnavailableReason } from "../../common/provider";
import type {
  ControlPlaneRange,
  ControlPlaneView,
  DimensionView,
  HealthState,
  MetricView,
  ProviderInfo,
  SeriesPoint,
  SeriesView,
  SourceState,
} from "../../common/summary";
import type { ControlPlaneMonitor, SourceRuntime } from "./monitor";
import type { StoredMetric } from "./series-store";

/** The most points of a series the renderer gets. */
export const maxPoints = 300;

/** The most series of one chart; the rest is summed as "other" where values add up. */
export const maxSeries = 20;

/** Dimensions with many values (names, resources) show fewer. */
const maxNamedSeries = 10;

const reasonPriority: readonly UnavailableReason[] = [
  "forbidden",
  "identity-mismatch",
  "credentials-expired",
  "cloud-denied",
  "no-credentials",
  "not-enabled",
  "version",
  "switched-off",
  "unreachable",
  "sampling",
  "not-exposed",
];

/** A metric only a history source gives. */
export const historyOnly: Unavailable = {
  reason: "not-exposed",
  message: "The cluster does not expose it live; its history has it: choose 1 h or more.",
};

/** A metric no history source gives. */
export const liveOnly: Unavailable = {
  reason: "not-exposed",
  message: "Not in the cluster's history: only Live shows it.",
};

const notReadable = (source: string): Unavailable => ({
  reason: "switched-off",
  message: `This version of Freelens cannot read the source ${source}.`,
});

/**
 * Who supplies a metric: the first source in order of preference whose last sample gave it. When
 * none does, the most actionable reason of the sources that map it, or the provider's reason for
 * not exposing it. Undefined both ways while the sources have not answered yet.
 */
export const resolveMetric = (
  monitor: ControlPlaneMonitor,
  id: CatalogId,
): { supplier?: SourceRuntime; unavailable?: Unavailable } => {
  const notExposed = monitor.selection.provider.notExposed[id];
  const mappers = monitor.sources.filter(
    ({ definition }) => definition.role !== "history" && id in definition.mappings,
  );
  const inHistory = monitor.sources.some(
    ({ definition }) => definition.role === "history" && id in definition.mappings,
  );

  if (mappers.length === 0 && inHistory) {
    return { unavailable: historyOnly };
  }
  const supplier = mappers.find(({ last }) => last?.metrics.has(id));

  if (supplier) {
    return { supplier };
  }

  const reasons = mappers.flatMap((runtime): Unavailable[] => {
    if (!runtime.runner) return [notReadable(runtime.definition.id)];
    if (!runtime.last) return [];

    const reason = runtime.last.missing.get(id) ?? runtime.last.unavailable;

    return reason ? [reason] : [];
  });

  if (notExposed && mappers.length === 0) {
    return { unavailable: { reason: "not-exposed", message: notExposed } };
  }

  const pending = mappers.some(({ runner, last, idle }) => runner && !last && !idle);

  if (pending) {
    return {};
  }

  const best = [...reasons].sort(
    (left, right) => reasonPriority.indexOf(left.reason) - reasonPriority.indexOf(right.reason),
  )[0];

  return { unavailable: best ?? { reason: "not-exposed", message: notExposed ?? "No source gives it." } };
};

const dimensionsOfMapping = (mapping: Mapping | undefined): Dimension[] => {
  if (mapping?.kind === "prom" || mapping?.kind === "promql")
    return Object.keys(mapping.dimensions ?? {}) as Dimension[];
  if (mapping?.kind === "apf-dump") return ["priorityLevel"];
  if (mapping?.kind === "cloudwatch") {
    return [...new Set(mapping.metrics.flatMap(({ standsFor }) => Object.keys(standsFor ?? {}) as Dimension[]))];
  }

  return [];
};

const lastValue = (values: readonly number[]) => {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (!Number.isNaN(values[index])) return values[index];
  }

  return undefined;
};

const additive = (entry: CatalogEntry, mapping: Mapping | undefined) =>
  (entry.kind === "rate" || entry.kind === "gauge") && !(mapping?.kind === "prom" && mapping.aggregate === "max");

/** One dimension of a metric: its values summed (or, where they do not add up, the largest) over the others. */
const project = (
  stored: StoredMetric,
  dimension: Dimension,
  entry: CatalogEntry,
  mapping: Mapping | undefined,
): DimensionView => {
  const sums = additive(entry, mapping);
  const groups = new Map<string, number[]>();

  for (const [key, series] of stored.series) {
    const label = series.dimensions[dimension];

    if (key === "" || label === undefined) continue;

    const group = groups.get(label);

    if (!group) {
      groups.set(label, [...series.values]);
      continue;
    }

    series.values.forEach((value, index) => {
      if (Number.isNaN(value)) return;
      group[index] = Number.isNaN(group[index]) ? value : sums ? group[index] + value : Math.max(group[index], value);
    });
  }

  const ranked = [...groups]
    .map(([label, values]) => ({ label, values, latest: lastValue(values) }))
    .sort((left, right) => (right.latest ?? -1) - (left.latest ?? -1) || left.label.localeCompare(right.label));
  const limit = clusterTextDimensions.has(dimension) ? maxNamedSeries : maxSeries;
  const shown = ranked.length > limit ? ranked.slice(0, sums ? limit - 1 : limit) : ranked;
  const rest = ranked.slice(shown.length);
  const series: SeriesView[] = shown.map(({ label, values, latest }) => ({
    label,
    points: downsampleMinMax(pointsOf(stored.times, values), maxPoints),
    latest,
  }));

  if (sums && rest.length > 0) {
    const other = stored.times.map((_, index) =>
      rest.reduce((sum, { values }) => (Number.isNaN(values[index]) ? sum : sum + values[index]), 0),
    );

    series.push({
      label: "other",
      points: downsampleMinMax(pointsOf(stored.times, other), maxPoints),
      latest: lastValue(other),
    });
  }

  return { dimension, series, hidden: sums ? 0 : rest.length };
};

/** The value the health colours judge: the slowest webhook, otherwise the metric as a whole. */
export const judgedValue = (id: CatalogId, stored: StoredMetric | undefined): number | undefined => {
  if (!stored) return undefined;

  if (catalogEntry(id).component === "webhooks") {
    const latest = [...stored.series].filter(([key]) => key !== "").map(([, series]) => lastValue(series.values));
    const defined = latest.filter((value): value is number => value !== undefined);

    return defined.length > 0 ? Math.max(...defined) : undefined;
  }

  const total = stored.series.get("");

  return total ? lastValue(total.values) : undefined;
};

export const severityOf = (id: CatalogId, stored: StoredMetric | undefined): MetricView["severity"] => {
  const entry = catalogEntry(id);

  if (entry.kind === "status") {
    return stored?.checks?.some(({ ok }) => !ok) ? "critical" : undefined;
  }

  const value = judgedValue(id, stored);
  const { warning, critical } = entry.thresholds ?? {};

  if (value === undefined) return undefined;
  if (critical !== undefined && value >= critical) return "critical";
  if (warning !== undefined && value >= warning) return "warning";

  return undefined;
};

export const replicaNoteOf = (monitor: ControlPlaneMonitor, supplier: SourceRuntime | undefined) => {
  if (supplier?.definition.kind !== "k8s-prometheus" || supplier.definition.format === "apf-csv") {
    return undefined;
  }

  const servers = Math.max(monitor.apiserverLeases ?? 0, monitor.replicasSeen());

  return servers > 1 ? `one API server of ${servers}` : undefined;
};

export const providerInfoOf = (monitor: ControlPlaneMonitor): ProviderInfo => {
  const { provider, detection, conflict } = monitor.selection;
  // Node signals are read when the page opens; they only say where a generic cluster runs.
  const cloudHint = monitor.selection.cloudHint ?? (monitor.node ? cloudHintOf({ node: monitor.node }) : undefined);

  return {
    id: provider.id,
    name: provider.name,
    badge: provider.badge,
    ...(provider.preview ? { preview: true } : {}),
    confidence: detection.confidence,
    signals: detection.signals,
    ...(conflict ? { conflict } : {}),
    ...(cloudHint ? { cloudHint } : {}),
    region: detection.identity?.region,
    clusterName: detection.identity?.clusterName,
    account: detection.identity?.account ?? detection.identity?.project,
    docs: provider.docs,
    notPublished: notPublishedOf(provider),
  };
};

export const sourceStateOf = (runtime: SourceRuntime): SourceState => {
  const { definition, runner, last } = runtime;
  const base = { id: definition.id, kind: definition.kind, role: definition.role };

  if (!runner) {
    return { ...base, state: "unavailable", unavailable: notReadable(definition.id) };
  }

  if (definition.role === "history") {
    const answer = runtime.history?.result;

    if (!answer) {
      return { ...base, state: runtime.history?.inFlight ? "pending" : "idle" };
    }

    return {
      ...base,
      state: answer.unavailable ? "unavailable" : "available",
      ...(answer.unavailable ? { unavailable: answer.unavailable } : {}),
      lastSampleAt: answer.time,
      durationMs: answer.durationMs,
    };
  }

  if (runtime.idle) {
    return { ...base, state: "idle" };
  }

  if (!last) {
    return { ...base, state: "pending" };
  }

  return {
    ...base,
    state: last.unavailable ? "unavailable" : "available",
    ...(last.unavailable ? { unavailable: last.unavailable } : {}),
    lastSampleAt: last.time,
    durationMs: last.durationMs,
    ...(last.bytes !== undefined ? { bytes: last.bytes } : {}),
    intervalSeconds: Math.round(runtime.intervalMs / 1000),
  };
};

export const metricViewOf = (monitor: ControlPlaneMonitor, id: CatalogId): MetricView => {
  const { supplier, unavailable } = resolveMetric(monitor, id);

  if (!supplier) {
    return { id, ...(unavailable ? { unavailable } : {}) };
  }

  return viewOfStored(
    id,
    monitor.store.get(id),
    supplier.definition.mappings[id],
    supplier.definition.id,
    replicaNoteOf(monitor, supplier),
  );
};

/**
 * A metric over a time range, from the first history source in order of preference that has it;
 * when none does, the most actionable reason of those that map it.
 */
export const historyMetricViewOf = (histories: readonly SourceRuntime[], id: CatalogId): MetricView => {
  const mappers = histories.filter(({ definition }) => id in definition.mappings);
  const supplier = mappers.find(({ history }) => history?.result?.metrics.has(id));

  if (supplier) {
    return viewOfStored(
      id,
      supplier.history!.result!.metrics.get(id),
      supplier.definition.mappings[id],
      supplier.definition.id,
    );
  }

  if (mappers.length === 0) {
    return { id, unavailable: liveOnly };
  }

  if (mappers.some(({ history }) => !history?.result)) {
    return { id };
  }

  const reasons = mappers.flatMap(({ history }) => {
    const reason = history?.result?.missing.get(id) ?? history?.result?.unavailable;

    return reason ? [reason] : [];
  });
  const best = [...reasons].sort(
    (left, right) => reasonPriority.indexOf(left.reason) - reasonPriority.indexOf(right.reason),
  )[0];

  return { id, unavailable: best ?? { reason: "not-exposed", message: "The history has no values for this range." } };
};

const viewOfStored = (
  id: CatalogId,
  stored: StoredMetric | undefined,
  mapping: Mapping | undefined,
  source: string,
  replicaNote?: string,
): MetricView => {
  const entry = catalogEntry(id);
  const total = stored?.series.get("");
  const byDimension =
    stored && entry.kind !== "status"
      ? dimensionsOfMapping(mapping)
          .map((dimension) => project(stored, dimension, entry, mapping))
          .filter(({ series }) => series.length > 0)
      : [];
  const severity = severityOf(id, stored);
  const latest = total ? lastValue(total.values) : undefined;

  return {
    id,
    source,
    ...(latest !== undefined ? { latest } : {}),
    ...(total && stored ? { total: downsampleMinMax(pointsOf(stored.times, total.values), maxPoints) } : {}),
    ...(byDimension.length > 0 ? { byDimension } : {}),
    ...(stored?.checks ? { checks: stored.checks } : {}),
    ...(severity ? { severity } : {}),
    ...(replicaNote ? { replicaNote } : {}),
  };
};

export const overallStatus = (metrics: readonly MetricView[]): HealthState => {
  const readyz = metrics.find(({ id }) => id === "health.readyz");

  if (metrics.some(({ severity }) => severity === "critical")) return "critical";
  if (metrics.some(({ severity }) => severity === "warning")) return "warning";

  return readyz?.latest === 1 ? "healthy" : "unknown";
};

/**
 * The status of a time range, from what it shows: no data at all is unknown, a threshold crossed is
 * a warning or critical, and data within the thresholds is healthy.
 */
export const rangeStatus = (metrics: readonly MetricView[]): HealthState => {
  if (
    !metrics.some(({ total, byDimension, checks }) => (total?.length ?? 0) > 0 || byDimension?.length || checks?.length)
  ) {
    return "unknown";
  }

  if (metrics.some(({ severity }) => severity === "critical")) return "critical";
  if (metrics.some(({ severity }) => severity === "warning")) return "warning";

  return "healthy";
};

/** The catalog without what the cluster's provider does not publish anywhere. */
export const publishedCatalog = (monitor: ControlPlaneMonitor): CatalogEntry[] => {
  const notPublished = new Set(notPublishedOf(monitor.selection.provider));

  return catalog.filter(({ id }) => !notPublished.has(id));
};

export const historyMessage =
  "Ranges beyond Live need a history source: CloudWatch on EKS, or Cloud Monitoring on GKE. This cluster has none.";

/**
 * What the page shows: the live buffers, or over a time range the history sources' answers, which
 * the caller reads first. The status is that of what is shown.
 */
export const buildView = (
  monitor: ControlPlaneMonitor,
  clusterId: string,
  range: ControlPlaneRange,
  histories?: readonly SourceRuntime[],
): ControlPlaneView => {
  const published = publishedCatalog(monitor);
  const live = published.map(({ id }) => metricViewOf(monitor, id));
  const metrics = range !== "live" && histories ? published.map(({ id }) => historyMetricViewOf(histories, id)) : live;
  const hasHistory = monitor.sources.some(
    ({ definition, runner }) => runner && definition.role !== "live" && definition.kind !== "k8s-prometheus",
  );

  return {
    clusterId,
    provider: providerInfoOf(monitor),
    range,
    status: metrics === live ? overallStatus(live) : rangeStatus(metrics),
    sources: monitor.sources.map(sourceStateOf),
    metrics,
    history: hasHistory ? { available: true } : { available: false, message: historyMessage },
    replicas: {
      seen: monitor.replicasSeen(),
      ...(monitor.apiserverLeases !== undefined ? { leases: monitor.apiserverLeases } : {}),
    },
    ...(monitor.sampledSince !== undefined ? { sampledSince: monitor.sampledSince } : {}),
    intervalSeconds: Math.round(monitor.intervalMs() / 1000),
    ...(monitor.webhooks ? { webhooks: monitor.webhooks.list, webhooksHidden: monitor.webhooks.hidden } : {}),
  };
};

/** The points of the metric as a whole, within the last `windowMs`. */
export const totalPoints = (stored: StoredMetric | undefined, sinceMs: number): SeriesPoint[] => {
  const total = stored?.series.get("");

  return stored && total ? pointsOf(stored.times, total.values).filter(([time]) => time >= sinceMs) : [];
};
