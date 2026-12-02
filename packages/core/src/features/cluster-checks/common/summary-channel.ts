/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel } from "@freelensapp/messaging";

import type { CheckSeverity } from "./finding";

/** How many findings a cluster has, by severity, as its frame last counted them. */
export interface ClusterCheckSummary {
  readonly clusterId: string;
  readonly counts: Readonly<Record<CheckSeverity, number>>;
  /** When the checks counted them, as epoch milliseconds. */
  readonly at: number;
}

/**
 * A cluster frame tells the main frame what its checks found, for the catalog. Relayed by the
 * main process, as frames of a window cannot message each other.
 */
export const clusterCheckSummaryChannel = getMessageChannel<ClusterCheckSummary>("cluster-checks:summary");
