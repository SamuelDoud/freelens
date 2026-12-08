/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudUnavailable } from "./unavailable";

/** Where a Kubernetes version stands in the platform's support. */
export type VersionSupport = "standard" | "extended" | "unsupported" | "unknown";

/** A health issue the platform reports, by its code, with how many resources it names: counted, never listed. */
export interface CloudHealthIssue {
  readonly code: string;
  readonly message: string;
  readonly resources: number;
}

export interface PostureAddon {
  readonly name: string;
  readonly version?: string;
  /** The platform's status, such as ACTIVE or DEGRADED. */
  readonly status?: string;
  readonly issues: readonly CloudHealthIssue[];
  /** The newest version compatible with the cluster's Kubernetes version, when newer than the installed one. */
  readonly newerVersion?: string;
}

export interface PostureNodeGroup {
  readonly name: string;
  /** "Node group" on EKS, "Node pool" on GKE. */
  readonly kind: "NodeGroup" | "NodePool";
  readonly kubernetesVersion?: string;
  /** The node image's release, such as an EKS AMI release version. */
  readonly imageRelease?: string;
  /** When the node image was built, in epoch milliseconds, when its release says so. */
  readonly imageBuiltAt?: number;
  readonly status?: string;
  readonly issues: readonly CloudHealthIssue[];
  readonly autoUpgrade?: boolean;
}

export interface PostureSubnet {
  readonly id: string;
  readonly zone?: string;
  readonly cidr?: string;
  /** Free IPv4 addresses; undefined for an IPv6-only subnet, which has no such count. */
  readonly availableIps?: number;
  /** The usable IPv4 addresses of the subnet's CIDR block. */
  readonly totalIps?: number;
}

/**
 * The cloud configuration of a cluster, at cluster and node-group level only, as the posture checks
 * read it. Nothing in it names a single machine.
 */
export interface CloudPostureReport {
  readonly provider: "eks" | "gke";
  readonly clusterName: string;
  /** The region or the location. */
  readonly location?: string;
  readonly readAt: number;
  readonly endpoint?: {
    readonly publicAccess: boolean;
    /** The public endpoint takes requests from any address. */
    readonly openToInternet: boolean;
    readonly publicCidrs: readonly string[];
  };
  readonly logging?: { readonly enabled: readonly string[]; readonly disabled: readonly string[] };
  /** Secrets are encrypted with a key of the user's (KMS or Cloud KMS) rather than the platform's default. */
  readonly secretsEncryptedWithOwnKey?: boolean;
  readonly version?: {
    readonly current: string;
    readonly support: VersionSupport;
    readonly endOfStandardSupport?: number;
    readonly endOfExtendedSupport?: number;
    /** EKS: the cluster goes on to extended support, billed at a higher hourly rate, when standard support ends. */
    readonly extendedSupportPolicy?: boolean;
  };
  /** GKE: the release channel and whether automatic upgrades are paused, and why. */
  readonly upgrades?: {
    readonly releaseChannel?: string;
    readonly paused: boolean;
    readonly pausedReasons: readonly string[];
  };
  readonly status?: string;
  readonly healthIssues: readonly CloudHealthIssue[];
  readonly addons?: readonly PostureAddon[];
  readonly nodeGroups?: readonly PostureNodeGroup[];
  readonly subnets?: readonly PostureSubnet[];
  /** GKE: the share of the pod address range that is reserved for nodes, 0 to 1. */
  readonly podRangeUtilization?: number;
  /** What could not be read, so that a clean report is not taken for more than it is. */
  readonly notes: readonly string[];
}

/** The posture of one cluster, as the cluster frame's checks read it. */
export type CloudPostureState =
  /** Not a cloud cluster, or the generic provider: nothing to read, nothing wrong. */
  | { readonly state: "none"; readonly message: string }
  | { readonly state: "unavailable"; readonly unavailable: CloudUnavailable }
  | { readonly state: "pending" }
  | { readonly state: "ready"; readonly report: CloudPostureReport; readonly nextRunAt: number };

export type InsightStatus = "passing" | "warning" | "error" | "unknown";

export interface DeprecatedApiClient {
  readonly userAgent: string;
  readonly requests: number;
  readonly lastRequest?: number;
}

export interface CloudInsightDeprecation {
  /** The API, as the platform names it: `/apis/flowcontrol.apiserver.k8s.io/v1beta2/flowschemas`. */
  readonly api: string;
  readonly replacement?: string;
  readonly stopServingVersion?: string;
  readonly clients: readonly DeprecatedApiClient[];
}

/** One of the platform's own upgrade findings. */
export interface CloudUpgradeInsight {
  readonly id: string;
  readonly provider: "eks" | "gke";
  readonly title: string;
  readonly category: string;
  readonly status: InsightStatus;
  readonly description: string;
  readonly recommendation?: string;
  /** The Kubernetes version the insight is about: the version an upgrade goes to. */
  readonly kubernetesVersion?: string;
  readonly deprecations: readonly CloudInsightDeprecation[];
}

export type CloudInsightsResult =
  | { readonly state: "none"; readonly message: string }
  | { readonly state: "unavailable"; readonly unavailable: CloudUnavailable }
  | { readonly state: "ready"; readonly insights: readonly CloudUpgradeInsight[]; readonly notes: readonly string[] };
