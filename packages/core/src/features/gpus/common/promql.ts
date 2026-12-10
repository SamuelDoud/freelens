/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { familyNamesOf } from "./exporters";

import type { GpuMetricId } from "./catalog";
import type { GpuExporterDefinition, GpuFamily } from "./exporters";
import type { GpuIdleSettings } from "./view";

/**
 * What the cluster's Prometheus holds of an exporter: which of its family names (the newest names
 * or the older ones, with or without `_total`), which label names the node, and the matcher that
 * keeps a shared backend's other clusters out.
 */
export interface PrometheusGpuSchema {
  readonly exporter: GpuExporterDefinition;
  /** The names present, as Prometheus has them. */
  readonly present: ReadonlySet<string>;
  readonly nodeLabel: string;
  /** Matchers added to every selector, such as `cluster="prod"`; may be empty. */
  readonly matchers: readonly string[];
}

/** A PromQL string literal. */
export const promString = (value: string): string => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A regular expression that matches exactly the values. */
export const exactRegex = (values: readonly string[]): string => values.map(escapeRegex).join("|");

/** Which names of all the exporter's families the Prometheus has: one query, answered from the index. */
export const presenceQuery = (exporter: GpuExporterDefinition, matchers: readonly string[] = []): string => {
  const names = Object.values(exporter.metrics).flatMap((families) => familyNamesOf(families ?? []));

  return `count by (__name__) (${selectorOf(`{__name__=~${promString(exactRegex(names))}}`, matchers)})`;
};

/** A few series of a family, with every label, to see which label names the node. */
export const labelsProbeQuery = (family: string, matchers: readonly string[] = []): string =>
  `topk(5, ${selectorOf(family, matchers)})`;

/** The node label of a schema: the first of the exporter's node labels that the probed series carry. */
export const nodeLabelOf = (
  exporter: GpuExporterDefinition,
  series: readonly Readonly<Record<string, string>>[],
): string =>
  exporter.labels.node.find((label) => series.some((labels) => labels[label])) ?? exporter.labels.node.at(-1)!;

const selectorOf = (base: string, matchers: readonly string[]): string => {
  if (matchers.length === 0) return base;

  const brace = base.indexOf("{");

  if (brace < 0) return `${base}{${matchers.join(",")}}`;

  const inner = base.slice(brace + 1, -1);

  return `${base.slice(0, brace)}{${[inner, ...matchers].filter(Boolean).join(",")}}`;
};

/** The first family of the metric that the Prometheus has, as it names it, with its scale. */
export const presentFamily = (
  schema: PrometheusGpuSchema,
  metric: GpuMetricId,
): { readonly name: string; readonly scale: number } | undefined => {
  for (const family of (schema.exporter.metrics[metric] ?? []) as readonly GpuFamily[]) {
    for (const name of [family.name, `${family.name}_total`]) {
      if (schema.present.has(name)) return { name, scale: family.scale ?? 1 };
    }
  }

  return undefined;
};

export const hasMetric = (schema: PrometheusGpuSchema, metric: GpuMetricId): boolean =>
  presentFamily(schema, metric) !== undefined;

/** The labels that tell one GPU or MIG instance from another. */
const keyLabels = (schema: PrometheusGpuSchema) => {
  const { labels } = schema.exporter;

  return [...new Set([...labels.uuid, ...labels.migInstance, ...labels.index, schema.nodeLabel])];
};

const podLabels = (schema: PrometheusGpuSchema) => {
  const { labels } = schema.exporter;

  return [...labels.pod, ...labels.namespace, ...labels.container];
};

const by = (labels: readonly string[]) => `by (${labels.join(", ")})`;

/**
 * The metric per GPU in the catalog's unit, or undefined when the Prometheus lacks it. `range`
 * wraps the selector in a function over a window, such as `max_over_time`.
 */
const perGpu = (
  schema: PrometheusGpuSchema,
  metric: GpuMetricId,
  options: { extra?: readonly string[]; range?: (selector: string) => string; withPods?: boolean } = {},
): string | undefined => {
  const family = presentFamily(schema, metric);

  if (!family) return undefined;

  const selector = selectorOf(family.name, [...schema.matchers, ...(options.extra ?? [])]);
  const value = options.range ? options.range(selector) : selector;
  const grouped = `max ${by([...keyLabels(schema), ...(options.withPods ? podLabels(schema) : [])])} (${value})`;

  return family.scale === 1 ? grouped : `${grouped} * ${family.scale}`;
};

/**
 * How busy each GPU is: the larger of utilisation and engine activity, as MIG instances report
 * only the latter. The `src` label keeps both apart until the maximum is taken.
 */
const busyPerGpu = (
  schema: PrometheusGpuSchema,
  options: { extra?: readonly string[]; range?: (selector: string) => string; withPods?: boolean } = {},
): string | undefined => {
  const parts = (["util", "engineActive"] as const).flatMap((metric) => {
    const expression = perGpu(schema, metric, options);

    return expression ? [`label_replace(${expression}, "src", "${metric}", "", "")`] : [];
  });

  if (parts.length === 0) return undefined;

  return `max ${by([...keyLabels(schema), ...(options.withPods ? podLabels(schema) : [])])} (${parts.join(" or ")})`;
};

const named = (expression: string, name: string) => `label_replace(${expression}, "m", "${name}", "", "")`;

const fbTotalPerGpu = (schema: PrometheusGpuSchema, extra: readonly string[] = []) => {
  const total = perGpu(schema, "fbTotal", { extra });

  if (total) return total;

  const used = perGpu(schema, "fbUsed", { extra });
  const free = perGpu(schema, "fbFree", { extra });
  const reserved = perGpu(schema, "fbReserved", { extra });

  if (!used || !free) return undefined;

  return reserved ? `(${used} + ${free} + ${reserved})` : `(${used} + ${free})`;
};

/** The names of every family the Prometheus has, as one regular expression. */
const presentNamesRegex = (schema: PrometheusGpuSchema) => exactRegex([...schema.present].sort());

/**
 * Every metric of the GPUs of some nodes, in one query. The node values are the node names and,
 * for an exporter that labels its series with its own pod's name, the names of those pods.
 */
export const liveQuery = (schema: PrometheusGpuSchema, nodeValues: readonly string[]): string => {
  const selector = selectorOf(`{__name__=~${promString(presentNamesRegex(schema))}}`, [
    ...schema.matchers,
    `${schema.nodeLabel}=~${promString(exactRegex(nodeValues))}`,
  ]);

  return `max ${by(["__name__", ...keyLabels(schema), ...schema.exporter.labels.model, ...podLabels(schema)])} (${selector})`;
};

/** The fleet's tiles, in one query: each aggregate carries its name in the label `m`. */
export const fleetQuery = (schema: PrometheusGpuSchema): string | undefined => {
  const busy = busyPerGpu(schema);
  const used = perGpu(schema, "fbUsed");
  const total = fbTotalPerGpu(schema);
  const temp = perGpu(schema, "temp");
  const power = perGpu(schema, "power");
  const parts = [
    busy && named(`count(${busy})`, "gpus"),
    busy && named(`avg(${busy})`, "busyAvg"),
    busy && named(`quantile(0.95, ${busy})`, "busyP95"),
    used && named(`sum(${used})`, "fbUsed"),
    total && named(`sum(${total})`, "fbTotal"),
    temp && named(`max(${temp})`, "tempMax"),
    power && named(`sum(${power})`, "power"),
  ].filter((part): part is string => Boolean(part));

  return parts.length > 0 ? parts.join(" or ") : undefined;
};

/** The fleet's history: average and p95 of how busy the GPUs were, and the share of memory used. */
export const fleetHistoryQuery = (schema: PrometheusGpuSchema): string | undefined => {
  const busy = busyPerGpu(schema);
  const used = perGpu(schema, "fbUsed");
  const total = fbTotalPerGpu(schema);
  const parts = [
    busy && named(`avg(${busy})`, "busyAvg"),
    busy && named(`quantile(0.95, ${busy})`, "busyP95"),
    used && total && named(`100 * sum(${used}) / sum(${total})`, "memoryPercent"),
  ].filter((part): part is string => Boolean(part));

  return parts.length > 0 ? parts.join(" or ") : undefined;
};

const podMatchers = (schema: PrometheusGpuSchema, pod: { namespace: string; name: string }) => {
  const { labels } = schema.exporter;

  // Each pair of labels is one way of naming the pod: `exported_pod` with `exported_namespace`, or `pod` with `namespace`.
  return labels.pod.map((podLabel, index) => [
    `${podLabel}=${promString(pod.name)}`,
    `${labels.namespace[index] ?? labels.namespace.at(-1)}=${promString(pod.namespace)}`,
  ]);
};

/** The history of one node's GPUs, or of the GPUs of one pod: how busy each was, and its memory used. */
export const scopeHistoryQuery = (
  schema: PrometheusGpuSchema,
  scope: { readonly node?: readonly string[]; readonly pod?: { namespace: string; name: string } },
): string | undefined => {
  const filters: (readonly string[])[] = scope.pod
    ? podMatchers(schema, scope.pod)
    : scope.node
      ? [[`${schema.nodeLabel}=~${promString(exactRegex(scope.node))}`]]
      : [[]];
  const parts = filters.flatMap((extra) => {
    const busy = busyPerGpu(schema, { extra });
    const used = perGpu(schema, "fbUsed", { extra });

    return [busy && named(busy, "busy"), used && named(used, "fbUsed")].filter((part): part is string => Boolean(part));
  });

  return parts.length > 0 ? parts.join(" or ") : undefined;
};

/** At most this many GPUs come back from a check's query, the worst first. */
export const signalLimit = 200;

/**
 * The GPUs whose busiest moment over the window stayed under the threshold, with the pods the
 * exporter names on them and the memory they still hold.
 */
export const idleQuery = (schema: PrometheusGpuSchema, settings: GpuIdleSettings): string | undefined => {
  const window = `${Math.round(settings.windowMinutes)}m`;
  const busy = busyPerGpu(schema, { withPods: true, range: (selector) => `max_over_time(${selector}[${window}])` });

  if (!busy) return undefined;

  const idle = `bottomk(${signalLimit}, ${busy} < ${settings.thresholdPercent})`;
  const used = perGpu(schema, "fbUsed");
  const on = `on (${keyLabels(schema).join(", ")})`;

  return used ? `${named(idle, "busy")} or ${named(`${used} and ${on} (${idle})`, "fbUsed")}` : named(idle, "busy");
};

/** The last XID of each GPU that reported one in the last hour. */
export const xidQuery = (schema: PrometheusGpuSchema): string | undefined => {
  const xid = perGpu(schema, "xid", { withPods: true, range: (selector) => `max_over_time(${selector}[1h])` });

  return xid ? `topk(${signalLimit}, ${xid} > 0)` : undefined;
};

/** Uncorrectable memory errors in the last day, failed row remaps, and retirements waiting for a reset. */
export const memoryErrorsQuery = (schema: PrometheusGpuSchema): string | undefined => {
  const dbe = perGpu(schema, "eccDbe", { range: (selector) => `increase(${selector}[24h])` });
  const failed = perGpu(schema, "rowRemapFailed");
  const pending = perGpu(schema, "retiredPending");
  const parts = [
    dbe && `label_replace(${dbe} > 0, "kind", "dbe", "", "")`,
    failed && `label_replace(${failed} > 0, "kind", "remap-failed", "", "")`,
    pending && `label_replace(${pending} > 0, "kind", "retired-pending", "", "")`,
  ].filter((part): part is string => Boolean(part));

  return parts.length > 0 ? `topk(${signalLimit}, ${parts.join(" or ")})` : undefined;
};

/** The share of the window that throttles worse than the usual power cap. */
export const throttleWindowMinutes = 15;

export const throttleShare = 0.2;

/**
 * GPUs held down by heat, a hardware slowdown or a power brake for a fifth of the last 15 minutes.
 * PromQL has no bitwise operators, so each bit of the reasons is tested arithmetically. Exporters
 * from 4.9 count the seconds of thermal throttling instead.
 */
export const throttleQuery = (schema: PrometheusGpuSchema): string | undefined => {
  const window = `${throttleWindowMinutes}m`;
  const reasons = perGpu(schema, "throttleReasons");
  const thermal = perGpu(schema, "thermalThrottleSeconds", { range: (selector) => `increase(${selector}[${window}])` });
  const parts: string[] = [];

  if (reasons) {
    const bits = [8, 32, 64, 128].map((bit) => `floor((${reasons}) / ${bit}) % 2`).join(" + ");
    const share = `avg_over_time(((${bits}) > bool 0)[${window}:1m]) > ${throttleShare}`;

    parts.push(named(share, "share"));
    parts.push(
      named(`max_over_time((${reasons})[${window}:1m]) and on (${keyLabels(schema).join(", ")}) (${share})`, "flags"),
    );
  }

  if (thermal) {
    parts.push(named(`${thermal} / ${throttleWindowMinutes * 60} > ${throttleShare}`, "thermalShare"));
  }

  return parts.length > 0 ? `topk(${signalLimit * 2}, ${parts.join(" or ")})` : undefined;
};
