/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { GpuMetricId, GpuUnit } from "./catalog";
import type { GpuPodRef, GpuReading } from "./readings";

export type GpuRange = "live" | "1h" | "6h" | "24h" | "7d";

export const gpuRanges: readonly GpuRange[] = ["live", "1h", "6h", "24h", "7d"];

export const gpuRangeTitles: Record<GpuRange, string> = {
  live: "Live",
  "1h": "1h",
  "6h": "6h",
  "24h": "24h",
  "7d": "7d",
};

export type GpuSourceId = "prometheus" | "exporters";

export const gpuSourceTitles: Record<GpuSourceId, string> = {
  prometheus: "Prometheus",
  exporters: "Exporters",
};

export type GpuUnavailableReason =
  | "not-found"
  | "no-exporter"
  | "forbidden"
  | "unreachable"
  | "sampling"
  | "not-needed"
  | "switched-off";

export const gpuReasonTitles: Record<GpuUnavailableReason, string> = {
  "not-found": "Not found",
  "no-exporter": "No exporter",
  forbidden: "Not allowed",
  unreachable: "Unreachable",
  sampling: "Sampling",
  "not-needed": "Not needed",
  "switched-off": "Off",
};

export interface GpuFix {
  readonly text: string;
  readonly note?: string;
}

export interface GpuUnavailable {
  readonly reason: GpuUnavailableReason;
  readonly message: string;
  readonly fix?: GpuFix;
  readonly retryAt?: number;
}

export interface GpuSourceState {
  readonly id: GpuSourceId;
  readonly state: "available" | "unavailable" | "pending" | "idle";
  readonly unavailable?: GpuUnavailable;
  readonly lastSampleAt?: number;
  readonly durationMs?: number;
  readonly bytes?: number;
  readonly intervalSeconds?: number;
  /** Exporters: how many nodes the last round read, and of how many asked. */
  readonly nodesRead?: number;
  readonly nodesAsked?: number;
}

/** An exporter pod to read, which the renderer finds among the cluster's pods. */
export interface GpuExporterTarget {
  readonly exporter: string;
  readonly node: string;
  readonly namespace: string;
  readonly pod: string;
  readonly port: number;
}

/** What a history chart is about, beyond the whole fleet. */
export interface GpuScope {
  readonly node?: string;
  readonly pod?: { readonly namespace: string; readonly name: string };
}

export interface GpuViewRequest {
  readonly clusterId: string;
  readonly range: GpuRange;
  /** The GPU nodes in view, whose GPUs the answer has; names of exporter pods too, as some exporters label so. */
  readonly nodes: readonly string[];
  /** The exporter pods of the nodes in view, read when Prometheus has no GPU metrics or Live is pinned to them. */
  readonly exporters: readonly GpuExporterTarget[];
  /** A few more exporter pods, a different few at each poll, so that the fleet fills in without Prometheus. */
  readonly sweep?: readonly GpuExporterTarget[];
  readonly scope?: GpuScope;
  /** Live from the exporters even when Prometheus has the metrics: fresher, for a few nodes. */
  readonly preferExporters?: boolean;
  /** How many GPU nodes the cluster has, to say how much of the fleet the exporters have covered. */
  readonly gpuNodes: number;
}

export interface GpuFleet {
  readonly source: GpuSourceId;
  readonly gpus: number;
  readonly busyAvg?: number;
  readonly busyP95?: number;
  readonly fbUsed?: number;
  readonly fbTotal?: number;
  readonly tempMax?: number;
  readonly power?: number;
  /** Exporters: the nodes whose last reading is recent enough to count. */
  readonly nodesSampled?: number;
  readonly at: number;
}

export type GpuPoint = readonly [number, number];

export interface GpuChartSeries {
  readonly label: string;
  readonly points: readonly GpuPoint[];
}

export interface GpuChart {
  readonly id: string;
  readonly title: string;
  readonly unit: GpuUnit;
  readonly series: readonly GpuChartSeries[];
  /** More series than the chart shows. */
  readonly hidden?: number;
}

export interface GpuView {
  readonly at: number;
  readonly range: GpuRange;
  /** Where Live values come from; undefined when no source has GPU metrics. */
  readonly liveSource?: GpuSourceId;
  readonly sources: readonly GpuSourceState[];
  readonly intervalSeconds: number;
  /** The GPUs of the nodes asked for. */
  readonly readings: readonly GpuReading[];
  readonly fleet?: GpuFleet;
  /** Live series of the GPUs asked for, since the page opened, by the reading's key. */
  readonly live: Readonly<Record<string, { readonly busy: readonly GpuPoint[]; readonly fbUsed: readonly GpuPoint[] }>>;
  /** Over a range: the fleet's, or the scope's, charts. */
  readonly charts: readonly GpuChart[];
  /** Why a range has nothing, when it does not. */
  readonly historyNote?: string;
  /** Catalog metrics the source does not have: not collected, or (for XID) none reported. */
  readonly missing: readonly GpuMetricId[];
  /** Whether the exporter labels GPUs with the pods that use them; unknown until a GPU is read in use. */
  readonly podMapping?: "present" | "absent";
}

export interface GpuIdleSettings {
  readonly thresholdPercent: number;
  readonly windowMinutes: number;
}

export const defaultGpuIdleSettings: GpuIdleSettings = { thresholdPercent: 5, windowMinutes: 60 };

export const readGpuIdleSettings = (value: unknown): GpuIdleSettings => {
  const stored = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const number = (candidate: unknown, min: number, max: number, fallback: number) =>
    typeof candidate === "number" && Number.isFinite(candidate) && candidate >= min && candidate <= max
      ? candidate
      : fallback;

  return {
    thresholdPercent: number(stored.thresholdPercent, 0, 100, defaultGpuIdleSettings.thresholdPercent),
    windowMinutes: Math.round(number(stored.windowMinutes, 5, 24 * 60, defaultGpuIdleSettings.windowMinutes)),
  };
};

export interface GpuSignalsRequest {
  readonly clusterId: string;
  readonly idle: GpuIdleSettings;
}

export interface GpuSignalGpu {
  readonly node?: string;
  readonly uuid?: string;
  readonly index?: string;
  readonly model?: string;
  readonly mig?: string;
  readonly pods: readonly GpuPodRef[];
}

export type GpuMemoryErrorKind = "dbe" | "remap-failed" | "retired-pending";

export type GpuSignalKind = "idle" | "xid" | "memory" | "throttle";

/**
 * What the checks that need metrics read, for the whole cluster: only the GPUs with something to
 * report. A kind that is undefined was not evaluated, which is never the same as none found.
 */
export interface GpuSignals {
  readonly at: number;
  readonly source?: GpuSourceId;
  readonly unavailable?: GpuUnavailable;
  readonly idle?: readonly (GpuSignalGpu & { readonly maxBusy: number; readonly fbUsed?: number })[];
  readonly xid?: readonly (GpuSignalGpu & { readonly xid: number })[];
  readonly memory?: readonly (GpuSignalGpu & { readonly kind: GpuMemoryErrorKind; readonly value: number })[];
  readonly throttle?: readonly (GpuSignalGpu & { readonly reasons: readonly string[]; readonly share: number })[];
  /** Kinds the source cannot answer: the exporter does not collect them, or they need Prometheus. */
  readonly notCollected: readonly GpuSignalKind[];
  /** Whether the answers were cut to the worst ones. */
  readonly truncated?: boolean;
  readonly idleSettings: GpuIdleSettings;
}
