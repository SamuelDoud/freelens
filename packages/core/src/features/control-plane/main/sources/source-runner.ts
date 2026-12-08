/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectionToken } from "@ogre-tools/injectable";
import { rbacFixYaml } from "../../common/rbac-fix";

import type { FetchResponse } from "@freelensapp/json-api";

import type { CatalogId } from "../../common/catalog";
import type { NodeSignal, SourceDefinition, SourceKind, Unavailable } from "../../common/provider";
import type { ControlPlaneRange, StatusCheck, WebhookView } from "../../common/summary";
import type { DerivedPoint } from "../engine/derive";
import type { ReduceStream } from "../engine/reduce-stream";
import type { StoredMetric } from "../engine/series-store";

export interface ClusterFetchInit {
  readonly accept?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

/** A GET of a path of the cluster's API, through the cluster's proxy with the user's credentials. */
export type ClusterFetch = (path: string, init?: ClusterFetchInit) => Promise<FetchResponse>;

export interface SourceContext {
  /** The cluster the source reads: a cloud source reads its cloud with the credentials tied to it. */
  readonly clusterId?: string;
  readonly fetch: ClusterFetch;
  readonly reduce: ReduceStream;
  readonly now: () => number;
  readonly signal: AbortSignal;
}

/** A time range a history source answers: its bounds, and the step of its points. */
export interface HistoryRange {
  readonly range: Exclude<ControlPlaneRange, "live">;
  readonly startMs: number;
  readonly endMs: number;
  readonly stepSeconds: number;
}

const rangeSeconds: Record<HistoryRange["range"], number> = {
  "1h": 3_600,
  "6h": 6 * 3_600,
  "24h": 24 * 3_600,
  "7d": 7 * 24 * 3_600,
};

/** The step of each range: whole minutes, as CloudWatch takes them, and at most a few hundred points. */
const rangeSteps: Record<HistoryRange["range"], number> = {
  "1h": 60,
  "6h": 300,
  "24h": 600,
  "7d": 3_600,
};

/** The range ending now, its bounds on whole steps so that two reads of the same range ask the same question. */
export const historyRangeOf = (range: HistoryRange["range"], now: number): HistoryRange => {
  const stepSeconds = rangeSteps[range];
  const endMs = Math.floor(now / (stepSeconds * 1000)) * stepSeconds * 1000;

  return { range, startMs: endMs - rangeSeconds[range] * 1000, endMs, stepSeconds };
};

/** What a history source answered for a range: whole series, by catalog metric. */
export interface HistoryResult {
  readonly time: number;
  readonly durationMs: number;
  readonly range: HistoryRange;
  readonly metrics: ReadonlyMap<CatalogId, StoredMetric>;
  /** Metrics the source maps but could not give for this range, and why. */
  readonly missing: ReadonlyMap<CatalogId, Unavailable>;
  /** Set when the source gave nothing at all. */
  readonly unavailable?: Unavailable;
}

export interface MetricResult {
  readonly values: ReadonlyMap<string, DerivedPoint>;
  readonly checks?: readonly StatusCheck[];
}

export interface SourceResult {
  readonly time: number;
  readonly durationMs: number;
  readonly bytes?: number;
  readonly metrics: ReadonlyMap<CatalogId, MetricResult>;
  /** Metrics the source maps but could not give this time, and why. */
  readonly missing: ReadonlyMap<CatalogId, Unavailable>;
  /** Set when the source gave nothing at all. */
  readonly unavailable?: Unavailable;
  readonly webhooks?: { readonly list: readonly WebhookView[]; readonly hidden: number };
  /** The number of API server identity leases. */
  readonly apiserverLeases?: number;
  /** One node's cloud markers; null when the cluster has no node to read. */
  readonly node?: NodeSignal | null;
  /** Families the source returned whose HELP says they are deprecated. */
  readonly deprecated?: readonly string[];
}

export interface SourceRunner {
  run(context: SourceContext): Promise<SourceResult>;
  /** For a source whose role is `history` or `both`: what it holds for a time range. */
  history?(context: SourceContext, range: HistoryRange): Promise<HistoryResult>;
  /** The distinct API servers the samples came from, for a source that tells them apart. */
  replicasSeen?(): number;
}

/** Makes the runner of each kind of source; phase by phase, kinds are added by registering one. */
export interface SourceRunnerFactory {
  readonly kind: SourceKind;
  create(source: SourceDefinition): SourceRunner;
}

export const sourceRunnerFactoryInjectionToken = getInjectionToken<SourceRunnerFactory>({
  id: "control-plane-source-runner-factory",
});

/** How long one request of a live source may take. */
export const requestTimeoutMs = 20_000;

/** The most decoded bytes of one response, beyond which the source is `unreachable`. */
export const maxResponseBytes = 64 * 1024 * 1024;

/** When a failed source is tried again. */
export const retryDelayMs = 60_000;

export const describeError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.name === "TimeoutError" ? "The request timed out" : error.message;
  }

  return String(error);
};

/** Why a response that is not 2xx gives no data, with the fix for a 403. */
export const unavailableFromStatus = (
  source: SourceDefinition,
  path: string,
  status: number,
  statusText: string,
  now: number,
): Unavailable => {
  const shownPath = path.split("?")[0];

  if (status === 403) {
    return {
      reason: "forbidden",
      message: `The API server refused GET ${shownPath}: your user may not read it.`,
      fix: { kind: "rbac-yaml", text: rbacFixYaml(source.requires.permissions) },
    };
  }

  if (status === 404) {
    return { reason: "not-exposed", message: `The API server does not serve ${shownPath}.` };
  }

  return {
    reason: "unreachable",
    message: `GET ${shownPath} answered ${status}${statusText ? ` ${statusText}` : ""}.`,
    retryAt: now + retryDelayMs,
  };
};

export const unreachable = (error: unknown, now: number): Unavailable => ({
  reason: "unreachable",
  message: describeError(error),
  retryAt: now + retryDelayMs,
});

/** The result of a source that gave nothing, whatever it maps. */
export const failedResult = (started: number, now: number, unavailable: Unavailable): SourceResult => ({
  time: now,
  durationMs: now - started,
  metrics: new Map(),
  missing: new Map(),
  unavailable,
});

/** A single value without dimensions, as the store keeps it. */
export const totalOnly = (value: number): Map<string, DerivedPoint> => new Map([["", { dimensions: {}, value }]]);
