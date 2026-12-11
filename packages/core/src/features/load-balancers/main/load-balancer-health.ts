/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isCloudUnavailable } from "../../cloud/common/unavailable";
import { classifyAwsError } from "../../cloud/main/aws/aws-errors";
import { classifyGcpError } from "../../cloud/main/gcp/gcp-access";
import { refKey } from "../common/cloud";
import { isThrottling, readAwsLoadBalancers } from "./aws-elb";
import { CallBudget, CallLimiter } from "./budget";
import { readGcpLoadBalancers } from "./gcp-lb";

import type { CloudUnavailable } from "../../cloud/common/unavailable";
import type { NoCloud, VerifiedCloudCluster } from "../../cloud/main/cluster-clouds";
import type { CloudLbRef, CloudLbResult, CloudLbState, SweepItem, SweepReport } from "../common/cloud";
import type { AwsMemory } from "./aws-elb";
import type { GcpMemory } from "./gcp-lb";

/** How long one object's cloud side is kept: the details read it again after this while they stay open. */
export const resultTtlMs = 30_000;
/** The calls one read of one object may make. */
export const callsPerObject = 10;
export const sweepIntervalMs = 10 * 60_000;
/** The calls one background sweep may make, over every object it reads. */
export const callsPerSweep = 50;
/** A sweep the cloud throttled waits this long. */
export const throttledBackoffMs = 5 * 60_000;
/** The first sweep waits this long for the plan to settle after the checks start. */
const firstSweepDelayMs = 5_000;

export interface LoadBalancerHealthDependencies {
  readonly forCluster: (clusterId: string) => Promise<VerifiedCloudCluster | CloudUnavailable | NoCloud>;
  readonly onDisconnect: (clusterId: string, callback: () => void) => () => void;
  readonly publish: (clusterId: string, report: SweepReport) => void;
  readonly now: () => number;
  readonly logInfo: (message: string) => void;
  /** The least time between the starts of two calls of one cluster. */
  readonly callIntervalMs?: number;
}

interface ClusterState {
  readonly results: Map<string, { state: CloudLbState; at: number }>;
  readonly reading: Map<string, Promise<CloudLbState>>;
  readonly aws: AwsMemory;
  readonly gcp: GcpMemory;
  readonly limiter: CallLimiter;
  plan: readonly SweepItem[];
  report: SweepReport;
  /** When each object was last read by a sweep, by uid. */
  readonly sweptAt: Map<string, number>;
  timer?: ReturnType<typeof setTimeout>;
  sweeping?: Promise<void>;
  stopWatching: () => void;
}

const isNoCloud = (value: unknown): value is NoCloud =>
  typeof value === "object" && value !== null && (value as NoCloud).none === true;

/**
 * The cloud side of the load balancers of every connected cluster: read for one object when its
 * details or the AI tool ask, and in a bounded background sweep of the objects the checks find
 * suspicious. Everything is forgotten when the cluster disconnects.
 */
export class LoadBalancerHealth {
  private readonly clusters = new Map<string, ClusterState>();

  constructor(private readonly dependencies: LoadBalancerHealthDependencies) {}

  private cluster(clusterId: string): ClusterState {
    let state = this.clusters.get(clusterId);

    if (!state) {
      state = {
        results: new Map(),
        reading: new Map(),
        aws: { targetGroups: new Map(), owned: new Map() },
        gcp: { backendGroups: new Map() },
        limiter: new CallLimiter(2, this.dependencies.callIntervalMs ?? 200),
        plan: [],
        report: { readAt: 0, results: {} },
        sweptAt: new Map(),
        stopWatching: this.dependencies.onDisconnect(clusterId, () => this.drop(clusterId)),
      };
      this.clusters.set(clusterId, state);
    }

    return state;
  }

  drop(clusterId: string) {
    const state = this.clusters.get(clusterId);

    if (!state) return;

    clearTimeout(state.timer);
    state.stopWatching();
    this.clusters.delete(clusterId);
  }

  dropAll() {
    for (const clusterId of [...this.clusters.keys()]) this.drop(clusterId);
  }

  private async readNow(
    clusterId: string,
    refs: readonly CloudLbRef[],
    budget: CallBudget,
    listeners: boolean,
  ): Promise<CloudLbState> {
    const verified = await this.dependencies.forCluster(clusterId);

    if (isNoCloud(verified)) return { state: "none", message: verified.message };
    if (isCloudUnavailable(verified)) return { state: "unavailable", unavailable: verified };

    const state = this.cluster(clusterId);
    const now = this.dependencies.now;

    try {
      if (verified.cloud === "aws") {
        const read = await readAwsLoadBalancers(refs, {
          access: verified.aws,
          identity: verified.identity,
          budget,
          limiter: state.limiter,
          memory: state.aws,
          now,
          listeners,
        });

        return { state: "ready", result: { cloud: "aws", ...read, readAt: now() } satisfies CloudLbResult };
      }

      if (verified.cloud === "gcp") {
        const read = await readGcpLoadBalancers(refs, {
          access: verified.gcp,
          identity: verified.identity,
          budget,
          limiter: state.limiter,
          memory: state.gcp,
          now,
        });

        return { state: "ready", result: { cloud: "gcp", loadBalancers: [], ...read, readAt: now() } };
      }

      return { state: "none", message: "Freelens reads no load balancer of Azure yet." };
    } catch (error) {
      if (verified.cloud === "aws") {
        return {
          state: "unavailable",
          unavailable: isThrottling(error)
            ? {
                reason: "unreachable",
                message: "AWS throttled the calls; they are tried again later.",
                retryAt: now() + throttledBackoffMs,
              }
            : classifyAwsError(
                error,
                verified.target,
                "elasticloadbalancing:Describe* (DescribeLoadBalancers, DescribeTargetGroups, DescribeTargetHealth, DescribeTags, DescribeListeners, DescribeInstanceHealth)",
              ),
        };
      }

      return {
        state: "unavailable",
        unavailable: classifyGcpError(
          error,
          (verified as Extract<VerifiedCloudCluster, { cloud: "gcp" }>).target,
          "compute.networkEndpointGroups.get, compute.backendServices.get, compute.regionBackendServices.get (roles/compute.viewer)",
        ),
      };
    }
  }

  /**
   * The cloud side of one object, for its details or the AI tool: from what was read in the last
   * 30 seconds, by the sweep too, unless `fresh` asks again.
   */
  async health(clusterId: string, refs: readonly CloudLbRef[], fresh = false): Promise<CloudLbState> {
    if (!refs.length) return { state: "none", message: "Its load balancer is not one Freelens reads from the cloud." };

    const state = this.cluster(clusterId);
    const key = refs.map(refKey).join("\n");
    const known = state.results.get(key);

    if (known && !fresh && this.dependencies.now() - known.at < resultTtlMs) return known.state;

    const reading = state.reading.get(key);

    if (reading) return reading;

    const read = this.readNow(clusterId, refs, new CallBudget(callsPerObject), true).finally(() =>
      state.reading.delete(key),
    );

    state.reading.set(key, read);

    const result = await read;

    if (this.clusters.get(clusterId) === state) state.results.set(key, { state: result, at: this.dependencies.now() });

    return result;
  }

  /**
   * What the background sweep reads: only the objects the checks' free signals mark suspicious, so a
   * healthy cluster makes no call. No items stops it. Answers with the last report.
   */
  setPlan(clusterId: string, items: readonly SweepItem[] | undefined): SweepReport | undefined {
    if (!items?.length) {
      const state = this.clusters.get(clusterId);

      if (state) {
        clearTimeout(state.timer);
        state.timer = undefined;
        state.plan = [];
      }

      return state?.report;
    }

    const state = this.cluster(clusterId);
    const uids = new Set(items.map(({ uid }) => uid));

    state.plan = items.filter(({ refs }) => refs.length);

    // A result of an object that is no longer suspicious is no longer news.
    state.report = {
      readAt: state.report.readAt,
      results: Object.fromEntries(Object.entries(state.report.results).filter(([uid]) => uids.has(uid))),
    };

    if (!state.timer && !state.sweeping && state.plan.length) this.schedule(clusterId, state, firstSweepDelayMs);

    return state.report;
  }

  private schedule(clusterId: string, state: ClusterState, delayMs: number) {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = undefined;

      if (this.clusters.get(clusterId) !== state || !state.plan.length) return;

      state.sweeping = this.sweep(clusterId, state).finally(() => {
        state.sweeping = undefined;
      });
    }, delayMs);
  }

  private async sweep(clusterId: string, state: ClusterState) {
    const budget = new CallBudget(callsPerSweep);
    const now = this.dependencies.now;
    const order = [...state.plan].sort(
      (left, right) => (state.sweptAt.get(left.uid) ?? 0) - (state.sweptAt.get(right.uid) ?? 0),
    );
    const results: Record<string, CloudLbState> = { ...state.report.results };
    let read = 0;
    let next = sweepIntervalMs;

    for (const item of order) {
      if (budget.remaining <= 0 || this.clusters.get(clusterId) !== state) break;

      const objectBudget = new CallBudget(Math.min(callsPerObject, budget.remaining));
      const result = await this.readNow(clusterId, item.refs, objectBudget, false);
      const spent = Math.min(callsPerObject, budget.remaining) - objectBudget.remaining;

      for (let call = 0; call < spent; call += 1) budget.take();

      results[item.uid] = result;
      state.sweptAt.set(item.uid, now());
      read += 1;

      if (result.state === "none") break;

      if (result.state === "unavailable") {
        if (result.unavailable.retryAt) next = Math.max(next, result.unavailable.retryAt - now());
        break;
      }
    }

    if (this.clusters.get(clusterId) !== state) return;

    state.report = { readAt: now(), results };
    this.dependencies.publish(clusterId, state.report);
    this.dependencies.logInfo(
      `[LOAD-BALANCERS]: swept ${read} of ${state.plan.length} suspicious load balancers (${callsPerSweep - budget.remaining} calls)`,
    );

    if (state.plan.length) this.schedule(clusterId, state, next);
  }
}
