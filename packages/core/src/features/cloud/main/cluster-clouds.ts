/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { resolveCloudTarget } from "../common/target";
import { isCloudUnavailable } from "../common/unavailable";
import { classifyAwsError } from "./aws/aws-errors";
import { describeEksCluster, eksIdentityOf, readEksInsights, readEksPosture } from "./eks/eks-cloud";
import { classifyGcpError } from "./gcp/gcp-access";
import { findGkeCluster, readGkeInsights, readGkePosture } from "./gke/gke-cloud";

import type { Cluster as EksCluster } from "@aws-sdk/client-eks";

import type { DetectedIdentity } from "../../control-plane/common/provider";
import type { CloudPurpose } from "../common/clouds";
import type { CloudIdentity } from "../common/identity";
import type { CloudInsightsResult, CloudPostureState } from "../common/posture";
import type { ClusterCloudPreferences } from "../common/preferences";
import type { ClusterCloudStatus } from "../common/state";
import type {
  AwsTarget,
  AzureTarget,
  CloudTarget,
  DetectedCloud,
  GcpTarget,
  KubeconfigSignals,
  TargetResolution,
} from "../common/target";
import type { CloudUnavailable } from "../common/unavailable";
import type { AwsClusterAccess } from "./aws/aws-access";
import type { AzureClusterAccess } from "./azure/azure-access";
import type { CloudGate } from "./cloud-gate";
import type { GcpClusterAccess } from "./gcp/gcp-access";
import type { GkeCluster } from "./gke/gke-cloud";

/** How often the posture checks read the cloud again while the cluster stays connected. */
export const postureIntervalMs = 6 * 60 * 60 * 1000;
/** After a failure, the next try waits this long, then the next; after that, Freelens waits for the user. */
export const failureBackoffMs = [60_000, 5 * 60_000] as const;

export interface CloudClusterInfo {
  readonly id: string;
  readonly name: string;
  readonly preferences: ClusterCloudPreferences;
  /** The cluster's proxy runs on another computer, with that computer's credentials. */
  readonly remoteHost?: string;
}

type ClusterRef = { readonly id: string; readonly name: string };

export interface ClusterCloudsDependencies {
  readonly clusterInfo: (clusterId: string) => CloudClusterInfo | undefined;
  /**
   * What the control-plane detection found and the kubeconfig entry of the cluster's context: a
   * local file read, no request.
   */
  readonly detect: (
    clusterId: string,
  ) => Promise<{ readonly detected: DetectedCloud; readonly signals: KubeconfigSignals } | undefined>;
  readonly gate: CloudGate;
  readonly aws: (cluster: ClusterRef, target: AwsTarget) => AwsClusterAccess;
  readonly gcp: (cluster: ClusterRef, target: GcpTarget) => GcpClusterAccess;
  readonly azure: (cluster: ClusterRef, target: AzureTarget) => AzureClusterAccess;
  /** Calls back once when the cluster disconnects; returns what stops watching. */
  readonly onDisconnect: (clusterId: string, callback: () => void) => () => void;
  readonly publishPosture: (clusterId: string, posture: CloudPostureState) => void;
  readonly now: () => number;
  readonly logInfo: (message: string) => void;
}

/** A cluster whose identity the cloud proved: what a cloud source of the cluster reads with. */
export type VerifiedCloudCluster =
  | {
      readonly cloud: "aws";
      readonly target: AwsTarget;
      readonly identity: CloudIdentity;
      readonly aws: AwsClusterAccess;
      /** The cluster as DescribeCluster gave it at the identity check. */
      readonly described: EksCluster;
    }
  | {
      readonly cloud: "gcp";
      readonly target: GcpTarget;
      readonly identity: CloudIdentity;
      readonly gcp: GcpClusterAccess;
      /** The Cluster resource as the identity check read it: which control-plane metrics are on. */
      readonly described: GkeCluster;
    }
  | {
      readonly cloud: "azure";
      readonly target: AzureTarget;
      readonly identity?: CloudIdentity;
      readonly azure: AzureClusterAccess;
    };

/** No cloud cluster: nothing to call, nothing wrong. */
export interface NoCloud {
  readonly none: true;
  readonly message: string;
}

interface Verification {
  readonly identity: CloudIdentity;
  /** What the cloud said about the cluster, for the posture checks to read on. */
  readonly described: unknown;
  readonly at: number;
}

interface ClusterState {
  readonly key: string;
  /** The kubeconfig's server, which the cloud's cluster must have as its endpoint. */
  readonly server: string;
  readonly cluster: ClusterRef;
  readonly resolution: TargetResolution;
  /** What detection read of the cluster's cloud, for the settings to show before credentials are tied. */
  readonly identity?: DetectedIdentity;
  readonly access?: AwsClusterAccess | GcpClusterAccess | AzureClusterAccess;
  verification?: Verification;
  verifying?: Promise<Verification | CloudUnavailable>;
  failure?: { unavailable: CloudUnavailable; attempts: number };
  posture?: CloudPostureState;
  postureRun?: Promise<CloudPostureState>;
  postureTimer?: ReturnType<typeof setTimeout>;
  stopWatching: () => void;
}

const noCloud = (message: string): NoCloud => ({ none: true, message });

export const isNoCloud = (value: unknown): value is NoCloud =>
  typeof value === "object" && value !== null && (value as NoCloud).none === true;

/**
 * The cloud side of every connected cluster: which credentials are tied to it, whether the cloud
 * proved it is the same cluster, and its posture. Connecting a cluster makes no cloud call: the
 * first comes when something needs one. Everything is forgotten when the cluster disconnects.
 */
export class ClusterClouds {
  private readonly states = new Map<string, ClusterState>();

  constructor(private readonly dependencies: ClusterCloudsDependencies) {}

  private async state(clusterId: string): Promise<ClusterState | undefined> {
    const info = this.dependencies.clusterInfo(clusterId);
    const found = info && (await this.dependencies.detect(clusterId));

    if (!info || !found) {
      this.drop(clusterId);

      return undefined;
    }

    const { detected, signals } = found;
    const key = JSON.stringify([detected, signals, info.preferences, info.remoteHost ?? ""]);
    const known = this.states.get(clusterId);

    if (known?.key === key) {
      return known;
    }

    this.drop(clusterId);

    const resolution = resolveCloudTarget(detected, signals, info.preferences, { remoteHost: info.remoteHost });
    const cluster = { id: info.id, name: info.name };
    const state: ClusterState = {
      key,
      server: signals.server,
      cluster,
      resolution,
      ...(detected.identity ? { identity: detected.identity } : {}),
      ...(resolution.kind === "target" ? { access: this.accessFor(cluster, resolution.target) } : {}),
      stopWatching: this.dependencies.onDisconnect(clusterId, () => this.drop(clusterId)),
    };

    this.states.set(clusterId, state);

    return state;
  }

  private accessFor(cluster: ClusterRef, target: CloudTarget) {
    switch (target.cloud) {
      case "aws":
        return this.dependencies.aws(cluster, target);
      case "gcp":
        return this.dependencies.gcp(cluster, target);
      case "azure":
        return this.dependencies.azure(cluster, target);
    }
  }

  /** Forgets a cluster: its identity, its failures, its posture and whatever credentials its clients hold. */
  drop(clusterId: string) {
    const state = this.states.get(clusterId);

    if (!state) {
      return;
    }

    this.states.delete(clusterId);
    clearTimeout(state.postureTimer);
    state.stopWatching();
    state.access?.destroy();
  }

  dropAll() {
    for (const clusterId of [...this.states.keys()]) this.drop(clusterId);
  }

  private fail(state: ClusterState, unavailable: CloudUnavailable): CloudUnavailable {
    const attempts = (state.failure?.attempts ?? 0) + 1;
    // An identity that does not match stops every call until the user acts, whatever the attempt.
    const wait = unavailable.reason === "identity-mismatch" ? undefined : failureBackoffMs[attempts - 1];
    const failed = { ...unavailable, ...(wait !== undefined ? { retryAt: this.dependencies.now() + wait } : {}) };

    state.failure = { unavailable: failed, attempts };
    state.verification = undefined;

    return failed;
  }

  /** The failure that still stands: the next try waits for its time, or for the user. */
  private standingFailure(state: ClusterState): CloudUnavailable | undefined {
    const failure = state.failure?.unavailable;

    if (!failure) {
      return undefined;
    }

    return failure.retryAt !== undefined && failure.retryAt <= this.dependencies.now() ? undefined : failure;
  }

  private async verify(state: ClusterState, server: string): Promise<Verification | CloudUnavailable> {
    const resolution = state.resolution;

    if (resolution.kind !== "target") {
      return { reason: "no-credentials", message: "No cloud credentials are tied to this cluster." };
    }

    const target = resolution.target;

    try {
      if (target.cloud === "aws") {
        const access = state.access as AwsClusterAccess;
        const described = await describeEksCluster(access, "identity");
        const identity = eksIdentityOf(described, target, server);

        return isCloudUnavailable(identity) ? identity : { identity, described, at: this.dependencies.now() };
      }

      if (target.cloud === "gcp") {
        const found = await findGkeCluster(state.access as GcpClusterAccess, server);

        return isCloudUnavailable(found)
          ? found
          : { identity: found.identity, described: found.cluster, at: this.dependencies.now() };
      }

      // AKS has no provider in this release: its identity is not checked, so nothing is read from it.
      return { reason: "not-enabled", message: "Freelens reads nothing of AKS clusters from Azure yet." };
    } catch (error) {
      return target.cloud === "aws"
        ? classifyAwsError(error, target, "eks:DescribeCluster")
        : classifyGcpError(error, target as GcpTarget, "container.clusters.get");
    }
  }

  /**
   * Proves that the cloud's cluster is the kubeconfig's, once per connection, before anything else
   * is read. `fresh` asks the cloud again, for the posture checks, which read what it answers.
   */
  private async verified(
    clusterId: string,
    purpose: CloudPurpose,
    options: { fresh?: boolean } = {},
  ): Promise<{ state: ClusterState; verification: Verification } | CloudUnavailable | NoCloud> {
    const state = await this.state(clusterId);

    if (!state) {
      return noCloud("The cluster is not known.");
    }

    const resolution = state.resolution;

    if (resolution.kind === "none") {
      return noCloud(resolution.message);
    }

    if (resolution.kind === "unavailable") {
      return resolution.unavailable;
    }

    const off = this.dependencies.gate.switchedOff({ cloud: resolution.target.cloud, purpose, cluster: state.cluster });

    if (off) {
      return off;
    }

    const failure = this.standingFailure(state);

    if (failure) {
      return failure;
    }

    if (state.verification && !options.fresh) {
      return { state, verification: state.verification };
    }

    state.verifying ??= (async () => {
      const result = await this.verify(state, state.server);

      if (isCloudUnavailable(result)) {
        return this.fail(state, result);
      }

      state.failure = undefined;
      state.verification = result;

      return result;
    })().finally(() => {
      state.verifying = undefined;
    });

    const result = await state.verifying;

    return isCloudUnavailable(result) ? result : { state, verification: result };
  }

  /**
   * A cluster's cloud, with its identity proven, for a cloud source to read with; or why there is
   * none. Each call it makes goes through the gate, for `purpose`.
   */
  async forCluster(
    clusterId: string,
    purpose: CloudPurpose,
  ): Promise<VerifiedCloudCluster | CloudUnavailable | NoCloud> {
    const result = await this.verified(clusterId, purpose);

    if (isCloudUnavailable(result) || isNoCloud(result)) {
      return result;
    }

    const { state, verification } = result;
    const target = (state.resolution as Extract<TargetResolution, { kind: "target" }>).target;

    switch (target.cloud) {
      case "aws":
        return {
          cloud: "aws",
          target,
          identity: verification.identity,
          aws: state.access as AwsClusterAccess,
          described: verification.described as EksCluster,
        };
      case "gcp":
        return {
          cloud: "gcp",
          target,
          identity: verification.identity,
          gcp: state.access as GcpClusterAccess,
          described: verification.described as GkeCluster,
        };
      case "azure":
        return { cloud: "azure", target, identity: verification.identity, azure: state.access as AzureClusterAccess };
    }
  }

  private schedulePosture(clusterId: string, state: ClusterState, at: number) {
    clearTimeout(state.postureTimer);
    state.postureTimer = setTimeout(
      () => {
        state.postureTimer = undefined;

        if (this.states.get(clusterId) === state) {
          void this.runPosture(clusterId, state).then((posture) =>
            this.dependencies.publishPosture(clusterId, posture),
          );
        }
      },
      Math.max(0, at - this.dependencies.now()),
    );
  }

  private async runPosture(clusterId: string, state: ClusterState): Promise<CloudPostureState> {
    state.postureRun ??= (async (): Promise<CloudPostureState> => {
      const result = await this.verified(clusterId, "posture", { fresh: true });

      if (isNoCloud(result)) {
        return { state: "none", message: result.message };
      }

      if (isCloudUnavailable(result)) {
        if (result.retryAt !== undefined) {
          this.schedulePosture(clusterId, state, result.retryAt);
        }

        return { state: "unavailable", unavailable: result };
      }

      const target = (state.resolution as Extract<TargetResolution, { kind: "target" }>).target;
      const now = this.dependencies.now;

      try {
        const report =
          target.cloud === "aws"
            ? await readEksPosture(state.access as AwsClusterAccess, result.verification.described as EksCluster, now)
            : await readGkePosture(state.access as GcpClusterAccess, result.verification.described as GkeCluster, now);
        const nextRunAt = now() + postureIntervalMs;

        this.schedulePosture(clusterId, state, nextRunAt);
        this.dependencies.logInfo(
          `[CLOUD]: posture of ${state.cluster.name} read (${report.notes.length} parts not read)`,
        );

        return { state: "ready", report, nextRunAt };
      } catch (error) {
        const unavailable =
          target.cloud === "aws"
            ? classifyAwsError(error, target, "eks:DescribeCluster")
            : classifyGcpError(error, target as GcpTarget);

        return { state: "unavailable", unavailable };
      }
    })().finally(() => {
      state.postureRun = undefined;
    });

    const posture = await state.postureRun;

    state.posture = posture;

    return posture;
  }

  /**
   * The cluster's posture: read once per connection, and every six hours while it stays connected.
   * A cluster that is not a cloud one, or whose cloud calls are off, answers at once, without a call.
   */
  async posture(clusterId: string): Promise<CloudPostureState> {
    const state = await this.state(clusterId);

    if (!state) {
      return { state: "none", message: "The cluster is not known." };
    }

    const resolution = state.resolution;

    if (resolution.kind === "none") {
      return { state: "none", message: resolution.message };
    }

    if (resolution.kind === "unavailable") {
      return { state: "unavailable", unavailable: resolution.unavailable };
    }

    const off = this.dependencies.gate.switchedOff({
      cloud: resolution.target.cloud,
      purpose: "posture",
      cluster: state.cluster,
    });

    if (off) {
      return { state: "unavailable", unavailable: off };
    }

    if (state.posture && state.postureTimer) {
      return state.posture;
    }

    return this.runPosture(clusterId, state);
  }

  /** The platform's upgrade insights, read when Upgrade preflight runs. */
  async upgradeInsights(clusterId: string, targetVersion: string): Promise<CloudInsightsResult> {
    const result = await this.verified(clusterId, "upgrade-insights");

    if (isNoCloud(result)) {
      return { state: "none", message: result.message };
    }

    if (isCloudUnavailable(result)) {
      return { state: "unavailable", unavailable: result };
    }

    const { state, verification } = result;
    const target = (state.resolution as Extract<TargetResolution, { kind: "target" }>).target;

    try {
      if (target.cloud === "aws") {
        return { state: "ready", ...(await readEksInsights(state.access as AwsClusterAccess, targetVersion)) };
      }

      const location = verification.identity.location ?? (target as GcpTarget).location;
      const name = verification.identity.clusterName ?? (target as GcpTarget).clusterName;

      if (!location || !name) {
        return {
          state: "ready",
          insights: [],
          notes: ["The cluster's location is not known: GKE insights were not read."],
        };
      }

      return { state: "ready", ...(await readGkeInsights(state.access as GcpClusterAccess, { location, name })) };
    } catch (error) {
      return {
        state: "unavailable",
        unavailable:
          target.cloud === "aws"
            ? classifyAwsError(error, target, "eks:ListInsights")
            : classifyGcpError(error, target as GcpTarget, "recommender.containerDiagnosisInsights.list"),
      };
    }
  }

  /** What Cluster Settings → Cloud shows: from what is known, with no call. */
  async status(clusterId: string): Promise<ClusterCloudStatus> {
    const state = await this.state(clusterId);

    if (!state) {
      return { clusterId, state: "none", message: "The cluster is not known." };
    }

    const resolution = state.resolution;

    if (resolution.kind === "none") {
      return { clusterId, state: "none", message: resolution.message };
    }

    if (resolution.kind === "unavailable") {
      const { region, location, clusterName } = state.identity ?? {};

      return {
        clusterId,
        state: "unavailable",
        message: resolution.unavailable.message,
        ...(resolution.cloud ? { cloud: resolution.cloud } : {}),
        ...(resolution.provider ? { provider: resolution.provider } : {}),
        ...((region ?? location) ? { region: region ?? location } : {}),
        ...(clusterName ? { cloudClusterName: clusterName } : {}),
        unavailable: resolution.unavailable,
      };
    }

    const target = resolution.target;
    const details = {
      cloud: target.cloud,
      provider: target.provider,
      tiedBy: target.tiedBy,
      ...(target.cloud === "aws"
        ? { profile: target.profile ?? "default", region: target.region, cloudClusterName: target.clusterName }
        : {}),
      ...(target.cloud === "gcp"
        ? {
            region: target.location,
            cloudClusterName: target.clusterName,
            ...(target.project ? { profile: target.project } : {}),
          }
        : {}),
      ...(state.posture?.state === "ready"
        ? { posture: { readAt: state.posture.report.readAt, nextRunAt: state.posture.nextRunAt } }
        : {}),
    };
    const off = this.dependencies.gate.switchedOff({
      cloud: target.cloud,
      purpose: "identity",
      cluster: state.cluster,
    });

    if (off) {
      return { clusterId, state: "off", message: off.message, unavailable: off, ...details };
    }

    const failure = state.failure?.unavailable;

    if (failure) {
      return { clusterId, state: "unavailable", message: failure.message, unavailable: failure, ...details };
    }

    if (state.verification) {
      return {
        clusterId,
        state: "verified",
        message: "The cloud's cluster has the kubeconfig's endpoint.",
        identity: { endpoint: state.verification.identity.endpoint, checkedAt: state.verification.at },
        ...details,
      };
    }

    return {
      clusterId,
      state: "idle",
      message: "Credentials are tied; no cloud call has been needed yet.",
      ...details,
    };
  }

  /** Forgets the cluster's failure and identity, so that the next need tries at once; reads the posture again if it was read. */
  async retry(clusterId: string): Promise<ClusterCloudStatus> {
    const state = this.states.get(clusterId);

    if (state) {
      state.failure = undefined;
      state.verification = undefined;

      if (state.posture) {
        clearTimeout(state.postureTimer);
        state.postureTimer = undefined;
        void this.runPosture(clusterId, state).then((posture) => this.dependencies.publishPosture(clusterId, posture));
      }
    }

    return this.status(clusterId);
  }
}
