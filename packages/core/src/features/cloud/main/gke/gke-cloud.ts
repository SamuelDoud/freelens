/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { matchesKubeconfigServer } from "../../common/endpoint";
import { classifyGcpError, GcpHttpError } from "../gcp/gcp-access";

import type { CloudIdentity } from "../../common/identity";
import type {
  CloudHealthIssue,
  CloudPostureReport,
  CloudUpgradeInsight,
  InsightStatus,
  PostureNodeGroup,
  VersionSupport,
} from "../../common/posture";
import type { CloudUnavailable } from "../../common/unavailable";
import type { GcpClusterAccess } from "../gcp/gcp-access";

/** The parts of the GKE Cluster resource Freelens reads. */
export interface GkeCluster {
  readonly name?: string;
  readonly location?: string;
  readonly endpoint?: string;
  readonly currentMasterVersion?: string;
  readonly status?: string;
  readonly conditions?: readonly { readonly code?: string; readonly message?: string }[];
  readonly releaseChannel?: { readonly channel?: string };
  readonly autopilot?: { readonly enabled?: boolean };
  readonly privateClusterConfig?: {
    readonly privateEndpoint?: string;
    readonly publicEndpoint?: string;
    readonly enablePrivateEndpoint?: boolean;
  };
  readonly masterAuthorizedNetworksConfig?: AuthorizedNetworks;
  readonly controlPlaneEndpointsConfig?: {
    readonly dnsEndpointConfig?: { readonly endpoint?: string };
    readonly ipEndpointsConfig?: {
      readonly enabled?: boolean;
      readonly enablePublicEndpoint?: boolean;
      readonly publicEndpoint?: string;
      readonly privateEndpoint?: string;
      readonly authorizedNetworksConfig?: AuthorizedNetworks;
    };
  };
  readonly databaseEncryption?: { readonly state?: string; readonly keyName?: string };
  readonly loggingConfig?: { readonly componentConfig?: { readonly enableComponents?: readonly string[] } };
  readonly monitoringConfig?: { readonly componentConfig?: { readonly enableComponents?: readonly string[] } };
  readonly ipAllocationPolicy?: { readonly defaultPodIpv4RangeUtilization?: number };
}

interface AuthorizedNetworks {
  readonly enabled?: boolean;
  readonly cidrBlocks?: readonly { readonly cidrBlock?: string }[];
}

interface GkeUpgradeInfo {
  readonly autoUpgradeStatus?: readonly string[];
  readonly pausedReason?: readonly string[];
  readonly endOfStandardSupportTimestamp?: string;
  readonly endOfExtendedSupportTimestamp?: string;
}

interface GkeNodePool {
  readonly name?: string;
  readonly version?: string;
  readonly status?: string;
  readonly statusMessage?: string;
  readonly management?: { readonly autoUpgrade?: boolean };
  readonly conditions?: readonly { readonly code?: string; readonly message?: string }[];
}

const container = "https://container.googleapis.com/v1";

const clusterUrl = (project: string, location: string, name: string) =>
  `${container}/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/clusters/${encodeURIComponent(name)}`;

/** Every endpoint the cluster answers on: public, private and DNS. */
export const gkeEndpoints = (cluster: GkeCluster): (string | undefined)[] => [
  cluster.endpoint,
  cluster.privateClusterConfig?.privateEndpoint,
  cluster.privateClusterConfig?.publicEndpoint,
  cluster.controlPlaneEndpointsConfig?.ipEndpointsConfig?.publicEndpoint,
  cluster.controlPlaneEndpointsConfig?.ipEndpointsConfig?.privateEndpoint,
  cluster.controlPlaneEndpointsConfig?.dnsEndpointConfig?.endpoint,
];

export const gkeIdentityOf = (
  cluster: GkeCluster,
  project: string,
  server: string,
): CloudIdentity | CloudUnavailable => {
  if (!matchesKubeconfigServer(gkeEndpoints(cluster), server)) {
    return {
      reason: "identity-mismatch",
      message: `The GKE cluster ${cluster.name} in ${project} does not have the kubeconfig's endpoint ${server}: no cloud call is made for this cluster.`,
    };
  }

  return {
    endpoint: cluster.endpoint ?? server,
    project,
    ...(cluster.location ? { location: cluster.location, region: cluster.location.replace(/-[a-z]$/, "") } : {}),
    ...(cluster.name ? { clusterName: cluster.name } : {}),
    status: Object.fromEntries(
      [
        ["version", cluster.currentMasterVersion],
        ["releaseChannel", cluster.releaseChannel?.channel],
        ["status", cluster.status],
        ["mode", cluster.autopilot?.enabled ? "Autopilot" : undefined],
      ].filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
  };
};

/**
 * Finds the kubeconfig's cluster: by its name when the kubeconfig's names say it, otherwise by its
 * endpoint among the clusters of the project. Never in another project.
 */
export const findGkeCluster = async (
  access: GcpClusterAccess,
  server: string,
): Promise<{ cluster: GkeCluster; identity: CloudIdentity } | CloudUnavailable> => {
  const { project, location, clusterName } = access.target;

  if (!project) {
    return {
      reason: "no-credentials",
      message: "The GKE cluster's project is not known. Name it in Cluster Settings → Cloud.",
    };
  }

  try {
    if (location && clusterName) {
      const cluster = await access.request<GkeCluster>("identity", clusterUrl(project, location, clusterName));
      const identity = gkeIdentityOf(cluster, project, server);

      return "reason" in identity ? identity : { cluster, identity };
    }

    const list = await access.request<{ clusters?: GkeCluster[] }>(
      "identity",
      `${container}/projects/${encodeURIComponent(project)}/locations/-/clusters`,
    );
    const cluster = (list.clusters ?? []).find((each) => matchesKubeconfigServer(gkeEndpoints(each), server));

    if (!cluster) {
      return {
        reason: "identity-mismatch",
        message: `No GKE cluster of the project ${project} has the kubeconfig's endpoint ${server}.`,
      };
    }

    return { cluster, identity: gkeIdentityOf(cluster, project, server) as CloudIdentity };
  } catch (error) {
    if (error instanceof GcpHttpError && error.status === 404) {
      return {
        reason: "identity-mismatch",
        message: `GKE has no cluster ${clusterName} in ${project}/${location}.`,
      };
    }

    return classifyGcpError(error, access.target, "container.clusters.get");
  }
};

const conditionsOf = (conditions: GkeCluster["conditions"]): CloudHealthIssue[] =>
  (conditions ?? []).map((condition) => ({
    code: condition.code ?? "Unknown",
    message: condition.message ?? "",
    resources: 0,
  }));

export const gkeVersionSupport = (info: GkeUpgradeInfo | undefined, now: number): VersionSupport => {
  const standard = Date.parse(info?.endOfStandardSupportTimestamp ?? "");
  const extended = Date.parse(info?.endOfExtendedSupportTimestamp ?? "");

  if (Number.isFinite(standard) && now < standard) return "standard";
  if (Number.isFinite(extended) && now < extended) return "extended";
  if (Number.isFinite(standard) || Number.isFinite(extended)) return "unsupported";

  return "unknown";
};

/**
 * The posture of a GKE cluster: its configuration from the Cluster resource already read, its
 * upgrade info (support dates, paused auto-upgrades) and its node pools.
 */
export const readGkePosture = async (
  access: GcpClusterAccess,
  cluster: GkeCluster,
  now: () => number,
): Promise<CloudPostureReport> => {
  const project = access.target.project ?? "";
  const location = cluster.location ?? access.target.location ?? "";
  const name = cluster.name ?? access.target.clusterName ?? "";
  const url = clusterUrl(project, location, name);
  const notes: string[] = [];
  const failed = (what: string, permission: string) => (error: unknown) => {
    notes.push(`${what} were not read: ${classifyGcpError(error, access.target, permission).message}`);

    return undefined;
  };

  const upgradeInfo = await access
    .request<GkeUpgradeInfo>("posture", `${url}:fetchClusterUpgradeInfo`)
    .catch(failed("The support dates and auto-upgrade status", "container.clusters.get"));
  const nodePools = await access
    .request<{ nodePools?: GkeNodePool[] }>("posture", `${url}/nodePools`)
    .then((answer) =>
      (answer.nodePools ?? []).map(
        (pool): PostureNodeGroup => ({
          name: pool.name ?? "",
          kind: "NodePool",
          ...(pool.version ? { kubernetesVersion: pool.version } : {}),
          ...(pool.status ? { status: pool.status } : {}),
          issues: [
            ...(pool.statusMessage
              ? [{ code: pool.status ?? "Status", message: pool.statusMessage, resources: 0 }]
              : []),
            ...conditionsOf(pool.conditions),
          ],
          ...(pool.management?.autoUpgrade !== undefined ? { autoUpgrade: pool.management.autoUpgrade } : {}),
        }),
      ),
    )
    .catch(failed("Node pools", "container.clusters.get"));

  const ip = cluster.controlPlaneEndpointsConfig?.ipEndpointsConfig;
  const authorized = ip?.authorizedNetworksConfig ?? cluster.masterAuthorizedNetworksConfig;
  const publicAccess =
    ip?.enablePublicEndpoint ??
    (cluster.privateClusterConfig ? !cluster.privateClusterConfig.enablePrivateEndpoint : true);
  const cidrs = authorized?.enabled ? (authorized.cidrBlocks ?? []).map((block) => block.cidrBlock ?? "") : [];
  const components = cluster.loggingConfig?.componentConfig?.enableComponents ?? [];
  const support = gkeVersionSupport(upgradeInfo, now());
  const paused = (upgradeInfo?.autoUpgradeStatus ?? []).some((status) => /PAUSED/.test(status));

  return {
    provider: "gke",
    clusterName: name,
    location,
    readAt: now(),
    endpoint: {
      publicAccess,
      openToInternet: publicAccess && (!authorized?.enabled || cidrs.some((cidr) => cidr === "0.0.0.0/0")),
      publicCidrs: authorized?.enabled ? cidrs : ["0.0.0.0/0"],
    },
    ...(cluster.loggingConfig
      ? {
          logging: {
            enabled: [...components],
            disabled: ["APISERVER", "SCHEDULER", "CONTROLLER_MANAGER"].filter((each) => !components.includes(each)),
          },
        }
      : {}),
    secretsEncryptedWithOwnKey: cluster.databaseEncryption?.state === "ENCRYPTED",
    ...(cluster.currentMasterVersion
      ? {
          version: {
            current: cluster.currentMasterVersion,
            support,
            ...(upgradeInfo?.endOfStandardSupportTimestamp
              ? { endOfStandardSupport: Date.parse(upgradeInfo.endOfStandardSupportTimestamp) }
              : {}),
            ...(upgradeInfo?.endOfExtendedSupportTimestamp
              ? { endOfExtendedSupport: Date.parse(upgradeInfo.endOfExtendedSupportTimestamp) }
              : {}),
            extendedSupportPolicy: cluster.releaseChannel?.channel === "EXTENDED",
          },
        }
      : {}),
    upgrades: {
      ...(cluster.releaseChannel?.channel ? { releaseChannel: cluster.releaseChannel.channel } : {}),
      paused,
      pausedReasons: [...(upgradeInfo?.pausedReason ?? [])],
    },
    ...(cluster.status ? { status: cluster.status } : {}),
    healthIssues: conditionsOf(cluster.conditions),
    ...(nodePools ? { nodeGroups: nodePools } : {}),
    ...(cluster.ipAllocationPolicy?.defaultPodIpv4RangeUtilization !== undefined
      ? { podRangeUtilization: cluster.ipAllocationPolicy.defaultPodIpv4RangeUtilization }
      : {}),
    notes,
  };
};

interface RecommenderInsight {
  readonly name?: string;
  readonly description?: string;
  readonly insightSubtype?: string;
  readonly severity?: string;
  readonly category?: string;
  readonly stateInfo?: { readonly state?: string };
  readonly targetResources?: readonly string[];
  readonly content?: {
    readonly targetClusters?: readonly { readonly clusterUri?: string }[];
    readonly apiDeprecationInsight?: readonly {
      readonly api?: string;
      readonly stopServingVersion?: string;
      readonly replacementApi?: string;
      readonly deprecatedClientStats?: readonly {
        readonly userAgent?: string;
        readonly numberOfRequestsLast30Days?: string | number;
        readonly lastRequestTime?: string;
      }[];
    }[];
  };
}

const severityStatus = (severity: string | undefined): InsightStatus =>
  severity === "HIGH" || severity === "CRITICAL" ? "error" : severity ? "warning" : "unknown";

/** At most this many insights are kept: the read quota is low, so it is read once per preflight. */
export const maxGkeInsights = 50;

/**
 * GKE deprecation insights of the cluster, from the Recommender, at the cluster's exact location.
 * Only active insights about this cluster are kept.
 */
export const readGkeInsights = async (
  access: GcpClusterAccess,
  cluster: { readonly location: string; readonly name: string },
): Promise<{ insights: CloudUpgradeInsight[]; notes: string[] }> => {
  const project = access.target.project ?? "";
  const answer = await access.request<{ insights?: RecommenderInsight[]; nextPageToken?: string }>(
    "upgrade-insights",
    `https://recommender.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(cluster.location)}/insightTypes/google.container.DiagnosisInsight/insights?pageSize=${maxGkeInsights}`,
  );
  const ofCluster = (insight: RecommenderInsight) =>
    [
      ...(insight.targetResources ?? []),
      ...(insight.content?.targetClusters ?? []).map((each) => each.clusterUri ?? ""),
    ].some((uri) => uri.endsWith(`/clusters/${cluster.name}`));
  const insights = (answer.insights ?? [])
    .filter((insight) => (insight.stateInfo?.state ?? "ACTIVE") === "ACTIVE" && ofCluster(insight))
    .map(
      (insight): CloudUpgradeInsight => ({
        id: insight.name ?? "",
        provider: "gke",
        title: insight.insightSubtype ?? "GKE insight",
        category: insight.category ?? "RELIABILITY",
        status: severityStatus(insight.severity),
        description: insight.description ?? "",
        ...(/K8S_(\d+)_(\d+)/.exec(insight.insightSubtype ?? "")
          ? {
              kubernetesVersion: (/K8S_(\d+)_(\d+)/.exec(insight.insightSubtype ?? "") as RegExpExecArray)
                .slice(1)
                .join("."),
            }
          : {}),
        deprecations: (insight.content?.apiDeprecationInsight ?? []).map((deprecation) => ({
          api: deprecation.api ?? "",
          ...(deprecation.replacementApi ? { replacement: deprecation.replacementApi } : {}),
          ...(deprecation.stopServingVersion ? { stopServingVersion: deprecation.stopServingVersion } : {}),
          clients: (deprecation.deprecatedClientStats ?? []).map((client) => ({
            userAgent: client.userAgent ?? "",
            requests: Number(client.numberOfRequestsLast30Days ?? 0),
            ...(Date.parse(client.lastRequestTime ?? "")
              ? { lastRequest: Date.parse(client.lastRequestTime ?? "") }
              : {}),
          })),
        })),
      }),
    );

  return {
    insights,
    notes: answer.nextPageToken ? [`Only the first ${maxGkeInsights} insights of the location were read.`] : [],
  };
};
