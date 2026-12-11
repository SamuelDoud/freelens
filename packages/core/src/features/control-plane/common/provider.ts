/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectionToken } from "@ogre-tools/injectable";

import type { CatalogId, Dimension } from "./catalog";

export type CloudId = "aws" | "gcp" | "azure";

/** The kubeconfig's credential plugin of the cluster's user, as the kubeconfig has it. */
export interface ExecPluginSignal {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly provideClusterInfo?: boolean;
}

/** A node's cloud markers: weak signals, read only when the page opens, from one node. */
export interface NodeSignal {
  readonly providerID?: string;
  readonly labels: Readonly<Record<string, string>>;
}

/** What Freelens already holds about a cluster; detection makes no request of its own. */
export interface DetectionSignals {
  /** The kubeconfig's server URL. */
  readonly server: string;
  readonly contextName: string;
  /** The name of the kubeconfig's cluster entry. */
  readonly clusterName: string;
  /** The name of the kubeconfig's user entry. */
  readonly userName: string;
  readonly exec?: ExecPluginSignal;
  /** The server's `gitVersion`. */
  readonly version?: string;
  /** The API groups discovery serves. */
  readonly apiGroups: readonly string[];
  readonly node?: NodeSignal;
  /** The provider the user chose for the cluster, which overrides every signal. */
  readonly choice?: string;
}

/** The signals of the detection precedence, strongest first. */
export type DetectionSignalKind =
  | "choice"
  | "credential-plugin"
  | "api-host"
  | "kubeconfig-names"
  | "discovery"
  | "version"
  | "nodes";

/** Node signals never select a managed provider alone; every other kind may. */
export const controlPlaneSignalKinds: ReadonlySet<DetectionSignalKind> = new Set([
  "choice",
  "credential-plugin",
  "api-host",
  "kubeconfig-names",
  "discovery",
  "version",
]);

export interface DetectionSignal {
  readonly kind: DetectionSignalKind;
  /** What was seen, in a few words, for the page and Cluster Settings: "aws eks get-token". */
  readonly detail: string;
}

/**
 * What detection could read about the cluster in its cloud. The account, the role and the profile
 * are shown to the user but never given to a model.
 */
export interface DetectedIdentity {
  readonly region?: string;
  readonly location?: string;
  readonly clusterName?: string;
  readonly partition?: string;
  readonly account?: string;
  readonly project?: string;
  readonly profile?: string;
  readonly roleArn?: string;
}

export interface Detection {
  /** 0 to 100. */
  readonly confidence: number;
  readonly signals: readonly DetectionSignal[];
  readonly identity?: DetectedIdentity;
}

/** The cloud a cluster's nodes run on, from node signals alone, which never select a provider. */
export interface CloudHint {
  readonly cloud: CloudId;
  readonly detail: string;
}

/**
 * Why a source, or a metric, has no data. The page and the AI tool turn the reason into words;
 * `message` says the specifics.
 */
export type UnavailableReason =
  | "not-exposed"
  | "forbidden"
  | "not-enabled"
  | "version"
  | "no-credentials"
  | "credentials-expired"
  | "cloud-denied"
  | "identity-mismatch"
  | "switched-off"
  | "unreachable"
  | "sampling";

export interface Unavailable {
  readonly reason: UnavailableReason;
  readonly message: string;
  /** What fixes it, to copy: RBAC YAML, or a command. */
  readonly fix?: {
    readonly kind: "rbac-yaml" | "command";
    readonly text: string;
    /** What running the command costs, when it turns on something billed. */
    readonly cost?: string;
  };
  /** When the source is tried again, in epoch milliseconds. */
  readonly retryAt?: number;
}

/** A label condition of a Prometheus mapping. */
export interface LabelFilter {
  readonly label: string;
  /** The label's value is one of these. */
  readonly in?: readonly string[];
  /** The label's value is none of these. */
  readonly notIn?: readonly string[];
  /** The label's value matches this regular expression, anchored. */
  readonly pattern?: string;
}

/**
 * A catalog metric from Prometheus text. The engine does the arithmetic: a `rate` and a `ratio`
 * come from the difference between two samples of the same API server, a `quantile` from the
 * difference of a histogram's buckets.
 */
export interface PromMapping {
  readonly kind: "prom";
  /** The metric family, newest name first: the first that the source returns is read. */
  readonly families: readonly string[];
  readonly derive: "gauge" | "rate" | "ratio" | "quantile";
  /** The quantile of a `quantile`, 0.5 or 0.99. */
  readonly quantile?: number;
  /**
   * Which label gives which catalog dimension; the engine normalizes the values. Several labels are
   * joined with dots, leaving out empty ones: `["resource", "group"]` gives `deployments.apps`.
   */
  readonly dimensions?: Partial<Record<Dimension, string | readonly string[]>>;
  /** Only the samples that pass every filter count. */
  readonly filter?: readonly LabelFilter[];
  /** For a `ratio`: the samples of the numerator, among those that pass `filter`. */
  readonly numerator?: readonly LabelFilter[];
  /** How samples of the same dimension values combine: summed (the default), or the largest. */
  readonly aggregate?: "sum" | "max";
  /**
   * For a counter that the API server shows only once it counted something: its absence means
   * zero. A family name instead of `true` means zero only while that family is there.
   */
  readonly zeroWhenAbsent?: true | string;
}

/** A PromQL template for a query API; `{{cluster}}`-style placeholders are filled and escaped by the engine. */
export interface PromqlMapping {
  readonly kind: "promql";
  readonly query: string;
  /** Which label of the answer gives which dimension. */
  readonly dimensions?: Partial<Record<Dimension, string>>;
  /** How the series make the metric's total, when the query is grouped: summed (the default), or the largest. */
  readonly total?: "sum" | "max";
}

/** One CloudWatch metric of a mapping, and the dimension value it stands for; the total when it stands for none. */
export interface CloudWatchMetric {
  readonly name: string;
  readonly standsFor?: Partial<Record<Dimension, string>>;
}

/**
 * Catalog metrics from CloudWatch, where EKS publishes one metric per dimension value
 * (`apiserver_request_duration_seconds_GET_P99`). The cluster's dimension is the runner's.
 */
export interface CloudWatchMapping {
  readonly kind: "cloudwatch";
  readonly namespace: string;
  readonly statistic: "Sum" | "Average" | "Maximum" | "Minimum" | "SampleCount";
  /**
   * `rate`: a counter's Sum over the period, divided by the period; `gauge`: the statistic as it is;
   * `ratio`: the first metric over the second.
   */
  readonly derive: "rate" | "gauge" | "ratio";
  readonly metrics: readonly CloudWatchMetric[];
  /** The metrics are names of the same thing: the first the cluster publishes is read. */
  readonly alternatives?: boolean;
  /** How the metrics that stand for a value make the total when no metric is the total. */
  readonly total?: "sum" | "max";
}

export interface AzureMapping {
  readonly kind: "azure";
  readonly metricName: string;
  readonly aggregation: "Average" | "Maximum" | "Minimum" | "Total" | "Count";
  readonly filter?: string;
}

/** The engine's own object queries, each a bounded GET or list. */
export type ObjectQuery = "leader-leases" | "unscheduled-pods";

export interface ObjectsMapping {
  readonly kind: "objects";
  readonly query: ObjectQuery;
}

export interface HealthMapping {
  readonly kind: "health";
  readonly endpoint: "readyz" | "livez";
}

/** The API Priority and Fairness debug dump: a CSV of the priority levels. */
export interface ApfDumpMapping {
  readonly kind: "apf-dump";
  readonly column: "WaitingRequests" | "ExecutingRequests" | "RejectedRequests";
  readonly derive: "gauge" | "rate";
}

export type Mapping =
  | PromMapping
  | PromqlMapping
  | CloudWatchMapping
  | AzureMapping
  | ObjectsMapping
  | HealthMapping
  | ApfDumpMapping;

export type SourceKind =
  /** Prometheus text, or another text dump, from a path of the Kubernetes API. */
  | "k8s-prometheus"
  /** /livez and /readyz. */
  | "k8s-health"
  /** Leases, unscheduled pods, webhook configurations. */
  | "k8s-objects"
  | "cloudwatch"
  /** The PromQL API of Cloud Monitoring. */
  | "gcm-promql"
  | "azure-metrics"
  /** A Prometheus-compatible query API: AMP, Azure, in-cluster. */
  | "prometheus-http";

/** A Kubernetes RBAC rule, as it appears in a ClusterRole. */
export interface RbacRule {
  readonly nonResourceURLs?: readonly string[];
  readonly apiGroups?: readonly string[];
  readonly resources?: readonly string[];
  readonly verbs: readonly string[];
}

export type PermissionRequirement =
  | {
      readonly kind: "rbac";
      readonly rule: RbacRule;
      /** What it is for, in a few words. */
      readonly for: string;
    }
  | {
      readonly kind: "cloud";
      readonly cloud: CloudId;
      /** The IAM action or the role: `cloudwatch:GetMetricData`, `roles/monitoring.viewer`. */
      readonly action: string;
      readonly for: string;
      readonly billed?: boolean;
    };

/** A switch of Preferences → Cloud that a cloud source sits behind. */
export type CloudFeature =
  | "history"
  | "managed-prometheus"
  | "posture"
  | "upgrade-insights"
  | "audit-log"
  | "load-balancers";

export interface SourceRequirements {
  readonly permissions: readonly PermissionRequirement[];
  /** The oldest Kubernetes version the source works on, as "1.28". */
  readonly minimumVersion?: string;
  /** Cloud sources: the cloud whose tied credentials they use, and the switch they sit behind. */
  readonly cloud?: CloudId;
  readonly feature?: CloudFeature;
}

/** What one refresh of a billed source costs, for the cost guard. */
export interface CostModel {
  readonly unit: "metric" | "series" | "sample" | "gb-scanned";
  readonly usdPerUnit: number;
  readonly unitsPerRefresh: number;
}

export interface SourceDefinition {
  readonly id: string;
  readonly kind: SourceKind;
  /** "live" sources are sampled while the page is open; "history" sources answer time ranges. */
  readonly role: "live" | "history" | "both";
  /** For `k8s-prometheus`: the API path, and the format of what it returns. */
  readonly path?: string;
  readonly format?: "prometheus" | "apf-csv";
  readonly requires: SourceRequirements;
  readonly mappings: Partial<Record<CatalogId, Mapping>>;
  /** For billed sources only. */
  readonly cost?: CostModel;
  readonly cadence: { readonly liveSeconds?: number; readonly historyRefreshSeconds?: number };
  /** Read only when no earlier source supplies its metrics, as a fallback. */
  readonly fallback?: boolean;
}

/** What a cloud source needs to find the cluster: the detection and the kubeconfig's server. */
export interface IdentityContext {
  readonly detection: Detection;
  readonly server: string;
  readonly signal?: AbortSignal;
}

/** The cluster as the cloud knows it, proven to be the kubeconfig's. */
export interface CloudIdentity {
  readonly endpoint: string;
  readonly region?: string;
  readonly location?: string;
  readonly clusterName?: string;
  readonly account?: string;
  readonly project?: string;
  /** The cloud cluster's own status fields for the page's header: platform version, release channel… */
  readonly status?: Readonly<Record<string, string>>;
}

export type ProviderCapabilityId =
  | "posture"
  | "upgradeInsights"
  | "auditLog"
  | "loadBalancers"
  | "volumes"
  | "ipCapacity"
  | "healthEvents"
  | "discovery"
  | "identity";

/** What a provider can do beyond metrics; each capability's result type comes with the feature that uses it. */
export type ProviderCapabilities = Record<ProviderCapabilityId, (context: IdentityContext) => Promise<unknown>>;

export interface ControlPlaneProvider {
  /** Lowercase, stable: stored in settings and fixtures. "eks", "gke", "aks", "generic". */
  readonly id: string;
  /** "Amazon EKS". */
  readonly name: string;
  /** The short text of the badge: "EKS". */
  readonly badge: string;
  /** Shown as "preview" next to the badge until the provider has been validated on real clusters. */
  readonly preview?: boolean;
  /** The cloud whose credentials the cloud sources use, if any. */
  readonly cloud?: CloudId;

  /** Recognises a cluster from what Freelens already knows about it; no requests. */
  detect(signals: DetectionSignals): Detection | undefined;

  /**
   * Finds the cluster in the cloud with the credentials tied to it, and proves it is the same
   * cluster by comparing its API endpoint with the kubeconfig's. Only cloud sources need it.
   */
  resolveIdentity?(context: IdentityContext): Promise<CloudIdentity | Unavailable>;

  /** In order of preference: the first available source that maps a metric supplies it. */
  readonly sources: readonly SourceDefinition[];

  /**
   * Catalog metrics this platform does not expose anywhere, and why: what no setting, permission or
   * credential can change. The page, the overview strip and the sidebar leave them out; only the AI
   * tool names them, in one line. A metric a source maps is never one of them.
   */
  readonly notExposed: Partial<Record<CatalogId, string>>;

  /** Every Kubernetes RBAC rule and cloud permission any source needs, for the docs and the settings. */
  readonly permissions: readonly PermissionRequirement[];

  /** What the provider can do beyond metrics, each behind its own switch. */
  readonly capabilities?: Partial<ProviderCapabilities>;

  /** The pages the provider was written from; also linked from the page. */
  readonly docs: readonly { readonly title: string; readonly url: string }[];
}

/** The catalog metrics a provider does not publish anywhere, which nothing shows. */
export const notPublishedOf = (provider: Pick<ControlPlaneProvider, "notExposed">): CatalogId[] =>
  Object.keys(provider.notExposed) as CatalogId[];

export const controlPlaneProviderInjectionToken = getInjectionToken<ControlPlaneProvider>({
  id: "control-plane-provider-injection-token",
});

/** The id of the provider of every cluster that no other provider claims. */
export const genericProviderId = "generic";
