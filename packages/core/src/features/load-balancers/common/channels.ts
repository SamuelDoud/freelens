/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { CloudLbRef, CloudLbState, SweepItem, SweepReport } from "./cloud";

export interface CloudHealthRequest {
  readonly clusterId: string;
  readonly refs: readonly CloudLbRef[];
  /** Read again even when a result is younger than the cache keeps it: the user pressed Refresh. */
  readonly fresh?: boolean;
}

/** The cloud side of one load balancer, for its details or the AI tool. */
export const getLoadBalancerCloudHealthChannel = getRequestChannel<CloudHealthRequest, CloudLbState>(
  "load-balancers-get-cloud-health",
);

/** What the checks' sweep reads in the background; no items stops it. */
export const setLoadBalancerSweepChannel = getRequestChannel<
  { readonly clusterId: string; readonly items?: readonly SweepItem[] },
  SweepReport | undefined
>("load-balancers-set-sweep");

export const loadBalancerSweepChannel = getMessageChannel<{
  readonly clusterId: string;
  readonly report: SweepReport;
}>("load-balancers-sweep");
