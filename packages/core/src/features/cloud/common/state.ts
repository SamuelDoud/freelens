/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { CloudId, CloudPurpose } from "./clouds";
import type { CloudInsightsResult, CloudPostureState } from "./posture";
import type { CloudUnavailable } from "./unavailable";

export type CloudCallResult = "ok" | "refused" | "error";

/** One cloud call, as the live call log shows it. */
export interface CloudCallRecord {
  readonly time: number;
  readonly clusterId?: string;
  readonly clusterName?: string;
  readonly cloud: CloudId;
  readonly operation: string;
  readonly purpose: CloudPurpose;
  readonly billed: boolean;
  /** For a billed call: what it was estimated to cost before, and counted at after. */
  readonly estimatedUsd?: number;
  readonly costUsd?: number;
  readonly result: CloudCallResult;
  /** An error's code, or why the call was refused. */
  readonly detail?: string;
  readonly durationMs: number;
}

/** One operation of the month's call inventory. */
export interface CloudInventoryRow {
  readonly operation: string;
  readonly cloud: CloudId;
  readonly count: number;
  readonly lastCall: number;
  readonly costUsd: number;
}

export interface CloudUsageState {
  /** The local month, `YYYY-MM`. */
  readonly month: string;
  readonly spentUsd: number;
  readonly limitUsd: number;
  /** The limit row of the settings page, in words. */
  readonly limitText: string;
  /** The clusters the scaled limit counts: those with a billed read this month. */
  readonly countedClusters: number;
  readonly countedNodes: number;
  readonly inventory: readonly CloudInventoryRow[];
  /** The latest calls, newest first. */
  readonly recent: readonly CloudCallRecord[];
}

export const emptyCloudUsageState: CloudUsageState = {
  month: "",
  spentUsd: 0,
  limitUsd: 0,
  limitText: "",
  countedClusters: 0,
  countedNodes: 0,
  inventory: [],
  recent: [],
};

/** What Cluster Settings → Cloud shows about one cluster. */
export interface ClusterCloudStatus {
  readonly clusterId: string;
  /**
   * - `none`: not a cloud cluster, or the generic provider;
   * - `off`: cloud calls are switched off, for every cluster or this one;
   * - `unavailable`: a cloud cluster without usable credentials, or whose last attempt failed;
   * - `idle`: credentials are tied, and nothing has needed a cloud call yet;
   * - `verified`: the identity check passed.
   */
  readonly state: "none" | "off" | "unavailable" | "idle" | "verified";
  readonly message: string;
  readonly cloud?: CloudId;
  readonly provider?: string;
  /** What tied the credentials: "aws eks get-token, profile prod". */
  readonly tiedBy?: string;
  readonly profile?: string;
  readonly region?: string;
  readonly cloudClusterName?: string;
  readonly unavailable?: CloudUnavailable;
  readonly identity?: { readonly endpoint: string; readonly checkedAt: number };
  readonly posture?: { readonly readAt: number; readonly nextRunAt: number };
}

export const getCloudUsageStateChannel = getRequestChannel<void, CloudUsageState>("cloud-get-usage-state");

/** The usage changed: after calls, at most once a second, and when the settings change. */
export const cloudUsageStateChannel = getMessageChannel<CloudUsageState>("cloud-usage-state");

/** Billed reads crossed 80% or 100% of the month's limit, for the main window to tell the user. */
export const cloudNoticeChannel = getMessageChannel<{ readonly text: string; readonly level: "info" | "error" }>(
  "cloud-notice",
);

export const getClusterCloudStatusChannel = getRequestChannel<string, ClusterCloudStatus>("cloud-get-cluster-status");

/** The names of the user's AWS profiles, for the picker of Cluster Settings → Cloud; never their values. */
export const listAwsProfilesChannel = getRequestChannel<void, string[]>("cloud-list-aws-profiles");

/** Forgets a cluster's failures and identity, so that the next need tries again at once. */
export const retryClusterCloudChannel = getRequestChannel<string, ClusterCloudStatus>("cloud-retry-cluster");

/** The posture of a cluster: read in the background, once per connection and every six hours. */
export const getCloudPostureChannel = getRequestChannel<string, CloudPostureState>("cloud-get-posture");

/** A cluster's posture changed. */
export const cloudPostureChannel = getMessageChannel<{
  readonly clusterId: string;
  readonly posture: CloudPostureState;
}>("cloud-posture");

/** The platform's upgrade insights, read when Upgrade preflight runs. */
export const getCloudUpgradeInsightsChannel = getRequestChannel<
  { readonly clusterId: string; readonly targetVersion: string },
  CloudInsightsResult
>("cloud-get-upgrade-insights");
