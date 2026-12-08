/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CatalogId, Dimension } from "./catalog";
import type { CloudHint, DetectionSignal, SourceKind, Unavailable } from "./provider";

/** Live is what was sampled since the page opened, at most the last 15 minutes. */
export const controlPlaneRanges = ["live", "1h", "6h", "24h", "7d"] as const;

export type ControlPlaneRange = (typeof controlPlaneRanges)[number];

export type HealthState = "healthy" | "warning" | "critical" | "unknown";

/** The detected provider, as the page shows it. The account is shown on hover only, never to a model. */
export interface ProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly badge: string;
  readonly preview?: boolean;
  readonly confidence: number;
  readonly signals: readonly DetectionSignal[];
  /** Providers that claimed the cluster equally, when the tie gave the generic provider. */
  readonly conflict?: readonly string[];
  readonly cloudHint?: CloudHint;
  readonly region?: string;
  readonly clusterName?: string;
  readonly account?: string;
  readonly docs: readonly { readonly title: string; readonly url: string }[];
  /** The catalog metrics the platform does not publish anywhere: left out of every view. */
  readonly notPublished: readonly CatalogId[];
}

export interface SourceState {
  readonly id: string;
  readonly kind: SourceKind;
  readonly role: "live" | "history" | "both";
  /** `idle`: a fallback no metric needed. */
  readonly state: "available" | "unavailable" | "pending" | "idle";
  readonly unavailable?: Unavailable;
  readonly lastSampleAt?: number;
  readonly durationMs?: number;
  readonly bytes?: number;
  readonly intervalSeconds?: number;
}

/** A point of a series: epoch milliseconds and the value. */
export type SeriesPoint = readonly [number, number];

export interface SeriesView {
  /** The dimension value; `other` sums the values not shown. */
  readonly label: string;
  readonly points: readonly SeriesPoint[];
  readonly latest?: number;
}

/** A metric split by one of its dimensions: its top values, and how many more there are. */
export interface DimensionView {
  readonly dimension: Dimension;
  readonly series: readonly SeriesView[];
  readonly hidden: number;
}

export interface StatusCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly message?: string;
}

export interface MetricView {
  readonly id: CatalogId;
  /** The source that supplied it. */
  readonly source?: string;
  readonly unavailable?: Unavailable;
  readonly latest?: number;
  readonly total?: readonly SeriesPoint[];
  readonly byDimension?: readonly DimensionView[];
  /** For a `status` metric. */
  readonly checks?: readonly StatusCheck[];
  readonly severity?: "warning" | "critical";
  /** For a value computed from one API server's own metrics: "one API server of 3". */
  readonly replicaNote?: string;
}

export interface WebhookView {
  readonly configuration: string;
  readonly name: string;
  readonly type: "mutating" | "validating";
  readonly failurePolicy: string;
  readonly timeoutSeconds: number;
  readonly sideEffects?: string;
}

/** Every metric the provider publishes; those it does not are named only in `provider.notPublished`. */
export interface ControlPlaneView {
  readonly clusterId: string;
  readonly provider: ProviderInfo;
  readonly range: ControlPlaneRange;
  readonly status: HealthState;
  readonly sources: readonly SourceState[];
  readonly metrics: readonly MetricView[];
  /** Ranges other than Live need a history source. */
  readonly history: { readonly available: boolean; readonly message?: string };
  /** The distinct API servers the samples came from, and how many identity leases there are. */
  readonly replicas: { readonly seen: number; readonly leases?: number };
  readonly sampledSince?: number;
  readonly intervalSeconds: number;
  readonly webhooks?: readonly WebhookView[];
  /** How many webhooks there are beyond the ones listed. */
  readonly webhooksHidden?: number;
}

/** What the cheap background probe knows: the sidebar's dot and the overview's strip. */
export interface ControlPlaneStatus {
  readonly provider: Pick<ProviderInfo, "id" | "name" | "badge" | "preview" | "notPublished">;
  readonly status: HealthState;
  readonly readyz?: {
    readonly ok: boolean;
    readonly statusCode?: number;
    readonly checkedAt: number;
    readonly error?: string;
  };
  /** The last values sampled while the page was open in this session. */
  readonly latest?: {
    readonly at: number;
    readonly latencyP99?: number;
    readonly errorRatio?: number;
  };
}

export const healthWindows = ["15m", "1h", "6h", "24h", "7d"] as const;

export type HealthWindow = (typeof healthWindows)[number];

export interface MetricStats {
  readonly current: number;
  readonly min: number;
  readonly avg: number;
  readonly max: number;
  readonly p95: number;
  readonly trend: "rising" | "falling" | "steady";
}

export interface MetricReport {
  readonly id: CatalogId;
  readonly stats?: MetricStats;
  readonly unavailable?: Pick<Unavailable, "reason" | "message">;
  readonly failingChecks?: readonly StatusCheck[];
  readonly checks?: number;
  /** The largest values of a dimension whose values are names: webhooks, resources, priority levels. */
  readonly top?: { readonly dimension: Dimension; readonly values: readonly { label: string; value: number }[] };
  /** A change worth naming: "above 1% since 14:02, baseline 0.1%". */
  readonly notable?: string;
  readonly severity?: "warning" | "critical";
  readonly replicaNote?: string;
}

/** What `control_plane_health` reads: catalog values and source states, never an account, ARN or profile. */
export interface HealthReport {
  readonly provider: {
    readonly name: string;
    readonly badge: string;
    readonly region?: string;
    readonly preview?: boolean;
  };
  readonly window: HealthWindow;
  readonly status: HealthState;
  /** The samples the values come from. */
  readonly covered?: { readonly from: number; readonly to: number; readonly samples: number };
  /** Why the window is not covered in full. */
  readonly historyNote?: string;
  readonly sources: readonly {
    readonly id: string;
    readonly state: SourceState["state"];
    readonly reason?: string;
    readonly message?: string;
  }[];
  readonly metrics: readonly MetricReport[];
  /** What the platform does not publish anywhere, named rather than reported. */
  readonly notPublished?: readonly CatalogId[];
  readonly webhooks?: readonly WebhookView[];
}
