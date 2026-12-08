/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalog, catalogEntry, clusterTextDimensions } from "../../common/catalog";
import { formatMetric, utcTime } from "../../common/format";
import { notPublishedOf } from "../../common/provider";
import {
  historyMessage,
  metricViewOf,
  overallStatus,
  publishedCatalog,
  resolveMetric,
  sourceStateOf,
  totalPoints,
} from "./build-view";

import type { ControlPlaneComponent } from "../../common/catalog";
import type { HealthReport, HealthWindow, MetricReport, MetricStats, SeriesPoint } from "../../common/summary";
import type { ControlPlaneMonitor } from "./monitor";

const windowMs: Record<HealthWindow, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
};

/** How many names of a dimension the report lists. */
const topNames = 5;

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

export const statsOf = (points: readonly SeriesPoint[]): MetricStats | undefined => {
  if (points.length === 0) return undefined;

  const values = points.map(([, value]) => value);
  const sorted = [...values].sort((left, right) => left - right);
  const third = Math.max(1, Math.floor(values.length / 3));
  const early = mean(values.slice(0, third));
  const late = mean(values.slice(-third));
  const scale = Math.max(Math.abs(early), Math.abs(late));
  const trend =
    values.length < 3 || scale === 0 || Math.abs(late - early) / scale < 0.2
      ? "steady"
      : late > early
        ? "rising"
        : "falling";

  return {
    current: values.at(-1)!,
    min: sorted[0],
    avg: mean(values),
    max: sorted.at(-1)!,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))],
    trend,
  };
};

/**
 * "above 1% since 13:02 UTC; before that 0.1% on average": when the metric is past its warning
 * threshold now, since when, and what it was before.
 */
export const notableChange = (
  id: Parameters<typeof catalogEntry>[0],
  points: readonly SeriesPoint[],
): string | undefined => {
  const warning = catalogEntry(id).thresholds?.warning;

  if (warning === undefined || points.length === 0 || points.at(-1)![1] < warning) {
    return undefined;
  }

  let start = points.length - 1;

  while (start > 0 && points[start - 1][1] >= warning) start -= 1;

  const before = points.slice(0, start).map(([, value]) => value);

  return [
    `above ${formatMetric(id, warning)} since ${utcTime(points[start][0])} UTC`,
    before.length > 0 ? `before that ${formatMetric(id, mean(before))} on average` : "for the whole window",
  ].join("; ");
};

/**
 * What `control_plane_health` reads: per catalog metric its statistics over the window, or why it
 * has none; the names of the top offenders; the state of every source. The provider is named by
 * its name and region only.
 */
export const buildHealthReport = (
  monitor: ControlPlaneMonitor,
  window: HealthWindow,
  component: ControlPlaneComponent | undefined,
  now: number,
): HealthReport => {
  const since = now - windowMs[window];
  const { provider, detection } = monitor.selection;
  const metrics: MetricReport[] = [];
  const times = catalog.flatMap(({ id }) => monitor.store.get(id)?.times ?? []).filter((time) => time >= since);
  const from = times.length > 0 ? Math.min(...times) : undefined;
  const to = times.length > 0 ? Math.max(...times) : undefined;
  const samples = Math.max(
    0,
    ...catalog.map(({ id }) => monitor.store.get(id)?.times.filter((time) => time >= since).length ?? 0),
  );

  const notPublished = notPublishedOf(provider).filter((id) => !component || catalogEntry(id).component === component);

  for (const entry of publishedCatalog(monitor)) {
    if (component && entry.component !== component) continue;

    const { supplier, unavailable } = resolveMetric(monitor, entry.id);

    if (!supplier) {
      metrics.push({
        id: entry.id,
        unavailable: unavailable
          ? { reason: unavailable.reason, message: unavailable.message }
          : { reason: "sampling", message: "The first sample has not come back yet." },
      });
      continue;
    }

    const stored = monitor.store.get(entry.id);
    const view = metricViewOf(monitor, entry.id);
    const points = totalPoints(stored, since);
    const named = view.byDimension?.find(({ dimension }) => clusterTextDimensions.has(dimension));
    const failingChecks = view.checks?.filter(({ ok }) => !ok);
    const stats = entry.kind === "status" ? undefined : statsOf(points);
    const notable = notableChange(entry.id, points);

    metrics.push({
      id: entry.id,
      ...(stats ? { stats } : {}),
      ...(view.checks ? { checks: view.checks.length } : {}),
      ...(failingChecks && failingChecks.length > 0 ? { failingChecks } : {}),
      ...(named
        ? {
            top: {
              dimension: named.dimension,
              values: named.series
                .filter(({ label, latest }) => label !== "other" && latest !== undefined)
                .slice(0, topNames)
                .map(({ label, latest }) => ({ label, value: latest! })),
            },
          }
        : {}),
      ...(notable ? { notable } : {}),
      ...(view.severity ? { severity: view.severity } : {}),
      ...(view.replicaNote ? { replicaNote: view.replicaNote } : {}),
    });
  }

  const covered = from !== undefined && to !== undefined ? { from, to, samples } : undefined;
  const coversWindow = covered !== undefined && covered.from - since < 60_000;

  return {
    provider: {
      name: provider.name,
      badge: provider.badge,
      ...(detection.identity?.region ? { region: detection.identity.region } : {}),
      ...(provider.preview ? { preview: true } : {}),
    },
    window,
    status: overallStatus(catalog.map(({ id }) => metricViewOf(monitor, id))),
    ...(covered ? { covered } : {}),
    ...(coversWindow
      ? {}
      : {
          historyNote:
            window === "15m"
              ? "Only the live samples taken so far cover the window."
              : `Only live samples, at most the last 15 minutes, are available. ${historyMessage}`,
        }),
    sources: monitor.sources.map((runtime) => {
      const state = sourceStateOf(runtime);

      return {
        id: state.id,
        state: state.state,
        ...(state.unavailable ? { reason: state.unavailable.reason, message: state.unavailable.message } : {}),
      };
    }),
    metrics,
    ...(notPublished.length > 0 ? { notPublished } : {}),
    ...(monitor.webhooks && (!component || component === "webhooks") ? { webhooks: monitor.webhooks.list } : {}),
  };
};
