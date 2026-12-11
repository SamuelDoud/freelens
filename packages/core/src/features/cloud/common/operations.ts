/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudId, CloudPurpose } from "./clouds";

/** How a request is recognised as an operation, before it is sent. */
export type CloudOperationMatch =
  /** A command of an AWS SDK client, by the names the SDK gives them. */
  | { readonly kind: "aws-sdk"; readonly client: string; readonly command: string }
  /**
   * An action of an AWS Query API, signed and sent without an SDK client: EC2, STS, and ELB, whose
   * two APIs are told apart as `elbv2` (2015-12-01) and `elb` (Classic, 2012-06-01).
   */
  | { readonly kind: "aws-query"; readonly service: string; readonly action: string }
  /** A REST call, by method, host and path. */
  | {
      readonly kind: "http";
      readonly methods: readonly string[];
      readonly host: RegExp;
      readonly path: RegExp;
    };

export type CloudBillingUnit = "metric" | "request" | "series" | "sample" | "gb-scanned";

/** What one unit of a billed operation costs at list price (us-east-1, or the global price). */
export interface CloudBilling {
  readonly unit: CloudBillingUnit;
  readonly usdPerUnit: number;
  /** The price as the provider states it, for the settings page. */
  readonly price: string;
}

/**
 * One cloud operation Freelens may call. The list is the allowlist: an operation that is not on
 * it is refused before it is sent, and every operation on it only reads.
 */
export interface CloudOperation {
  /** The provider's own name for it: `eks:DescribeCluster`, `container.clusters.get`. */
  readonly id: string;
  readonly cloud: CloudId;
  /** The IAM action, or the permission, that allows it. */
  readonly permission: string;
  /** What may call it. */
  readonly purposes: readonly CloudPurpose[];
  /** Undefined for a free operation. */
  readonly billing?: CloudBilling;
  /** What Freelens reads with it, in a few words. */
  readonly for: string;
  /** When Freelens calls it. */
  readonly when: string;
  /** For a feature that is planned: nothing calls it yet, so the settings do not list it. */
  readonly planned?: true;
  readonly match: CloudOperationMatch;
}

const eks = (command: string): CloudOperationMatch => ({
  kind: "aws-sdk",
  client: "EKSClient",
  command: `${command}Command`,
});
const awsSdk = (client: string, command: string): CloudOperationMatch => ({
  kind: "aws-sdk",
  client,
  command: `${command}Command`,
});

const googleApi = (host: string, path: RegExp, methods: readonly string[] = ["GET"]): CloudOperationMatch => ({
  kind: "http",
  methods,
  host: new RegExp(`^${host.replace(/\./g, "\\.")}$`),
  path,
});

const segment = "[^/:?]+";
const gkeCluster = `/v1/projects/${segment}/locations/${segment}/clusters/${segment}`;

const perThousand = (usd: number) => usd / 1000;

export const cloudOperations: readonly CloudOperation[] = [
  {
    id: "eks:DescribeCluster",
    cloud: "aws",
    permission: "eks:DescribeCluster",
    purposes: ["identity", "posture", "history", "managed-prometheus", "upgrade-insights", "audit-log"],
    for: "the identity check (the cluster's endpoint), and the cluster's configuration for the posture checks",
    when: "once per connection, before any other call, and with the posture checks",
    match: eks("DescribeCluster"),
  },
  {
    id: "eks:DescribeClusterVersions",
    cloud: "aws",
    permission: "eks:DescribeClusterVersions",
    purposes: ["posture"],
    for: "the support status of the cluster's Kubernetes version and its end dates",
    when: "with the posture checks",
    match: eks("DescribeClusterVersions"),
  },
  {
    id: "eks:ListAddons",
    cloud: "aws",
    permission: "eks:ListAddons",
    purposes: ["posture"],
    for: "the cluster's EKS add-ons",
    when: "with the posture checks",
    match: eks("ListAddons"),
  },
  {
    id: "eks:DescribeAddon",
    cloud: "aws",
    permission: "eks:DescribeAddon",
    purposes: ["posture"],
    for: "an add-on's version, status and health issues",
    when: "with the posture checks, once per add-on",
    match: eks("DescribeAddon"),
  },
  {
    id: "eks:DescribeAddonVersions",
    cloud: "aws",
    permission: "eks:DescribeAddonVersions",
    purposes: ["posture"],
    for: "the add-on versions compatible with the cluster's Kubernetes version",
    when: "with the posture checks",
    match: eks("DescribeAddonVersions"),
  },
  {
    id: "eks:ListNodegroups",
    cloud: "aws",
    permission: "eks:ListNodegroups",
    purposes: ["posture"],
    for: "the cluster's managed node groups",
    when: "with the posture checks",
    match: eks("ListNodegroups"),
  },
  {
    id: "eks:DescribeNodegroup",
    cloud: "aws",
    permission: "eks:DescribeNodegroup",
    purposes: ["posture"],
    for: "a node group's image release, version and health issues (counted, never listed per node)",
    when: "with the posture checks, once per node group",
    match: eks("DescribeNodegroup"),
  },
  {
    id: "ec2:DescribeSubnets",
    cloud: "aws",
    permission: "ec2:DescribeSubnets",
    purposes: ["posture"],
    for: "the free IP addresses of the cluster's subnets, which the VPC CNI gives to pods",
    when: "with the posture checks",
    match: { kind: "aws-query", service: "ec2", action: "DescribeSubnets" },
  },
  {
    id: "eks:ListInsights",
    cloud: "aws",
    permission: "eks:ListInsights",
    purposes: ["upgrade-insights"],
    for: "EKS cluster insights: upgrade readiness, such as deprecated APIs still called",
    when: "when Upgrade preflight runs",
    match: eks("ListInsights"),
  },
  {
    id: "eks:DescribeInsight",
    cloud: "aws",
    permission: "eks:DescribeInsight",
    purposes: ["upgrade-insights"],
    for: "an insight's details: the clients that still call a deprecated API, and the recommendation",
    when: "when Upgrade preflight runs, once per insight that is not passing",
    match: eks("DescribeInsight"),
  },
  {
    id: "cloudwatch:ListMetrics",
    cloud: "aws",
    permission: "cloudwatch:ListMetrics",
    purposes: ["history"],
    billing: { unit: "request", usdPerUnit: perThousand(0.01), price: "$0.01 per 1,000 requests" },
    for: "which control-plane metrics the cluster publishes",
    when: "once per session, when the Control plane page first shows history",
    match: awsSdk("CloudWatchClient", "ListMetrics"),
  },
  {
    id: "cloudwatch:GetMetricData",
    cloud: "aws",
    permission: "cloudwatch:GetMetricData",
    purposes: ["history"],
    billing: { unit: "metric", usdPerUnit: perThousand(0.01), price: "$0.01 per 1,000 metrics requested" },
    for: "control-plane history",
    when: "when the Control plane page opens or changes range, and every 5 minutes while it is open",
    match: awsSdk("CloudWatchClient", "GetMetricData"),
  },
  {
    id: "aps:ListScrapers",
    cloud: "aws",
    permission: "aps:ListScrapers",
    purposes: ["managed-prometheus"],
    for: "the managed Prometheus scraper whose source is the cluster",
    when: "once per session",
    planned: true,
    match: awsSdk("AmpClient", "ListScrapers"),
  },
  {
    id: "aps:DescribeWorkspace",
    cloud: "aws",
    permission: "aps:DescribeWorkspace",
    purposes: ["managed-prometheus"],
    for: "the managed Prometheus workspace's query endpoint",
    when: "once per session",
    planned: true,
    match: awsSdk("AmpClient", "DescribeWorkspace"),
  },
  {
    id: "aps:QueryMetrics",
    cloud: "aws",
    permission: "aps:QueryMetrics",
    purposes: ["managed-prometheus"],
    billing: { unit: "sample", usdPerUnit: 0.1 / 1e9, price: "$0.10 per billion samples processed" },
    for: "control-plane history from the managed Prometheus",
    when: "as control-plane history",
    planned: true,
    match: {
      kind: "http",
      methods: ["GET", "POST"],
      host: /^aps-workspaces\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/,
      path: /^\/workspaces\/[^/]+\/api\/v1\/(query|query_range)$/,
    },
  },
  {
    id: "logs:StartQuery",
    cloud: "aws",
    permission: "logs:StartQuery",
    purposes: ["audit-log"],
    billing: { unit: "gb-scanned", usdPerUnit: 0.005, price: "$0.005 per GB scanned" },
    for: "a Logs Insights query of the cluster's audit log, for one object and one window",
    when: "when a timeline asks, with the audit log switched on",
    planned: true,
    match: awsSdk("CloudWatchLogsClient", "StartQuery"),
  },
  {
    id: "logs:GetQueryResults",
    cloud: "aws",
    permission: "logs:GetQueryResults",
    purposes: ["audit-log"],
    for: "the results of an audit-log query",
    when: "while an audit-log query runs",
    planned: true,
    match: awsSdk("CloudWatchLogsClient", "GetQueryResults"),
  },
  {
    id: "logs:StopQuery",
    cloud: "aws",
    permission: "logs:StopQuery",
    purposes: ["audit-log"],
    for: "stopping an audit-log query Freelens started, when it is no longer wanted",
    when: "when an audit-log query is cancelled",
    planned: true,
    match: awsSdk("CloudWatchLogsClient", "StopQuery"),
  },
  ...(
    [
      [
        "elbv2",
        "DescribeTargetGroups",
        "a target group's load balancer, port, protocol, health check and target type",
        "for a load balancer whose target groups are not known yet; kept for an hour",
      ],
      [
        "elbv2",
        "DescribeLoadBalancers",
        "a load balancer's type, scheme and state (active, provisioning, impaired, failed)",
        "when a load balancer's details are open, and for the ones the checks find suspicious",
      ],
      [
        "elbv2",
        "DescribeTargetHealth",
        "the health of a target group's targets, with the reason of each unhealthy one",
        "every 30 seconds while a load balancer's details are open, and every 10 minutes for the ones the checks find suspicious, at most 50 a sweep",
      ],
      ["elbv2", "DescribeListeners", "a load balancer's listener ports and protocols", "when its details are open"],
      [
        "elbv2",
        "DescribeTags",
        "the tags that prove a load balancer found by its name belongs to this cluster",
        "once for a load balancer found by its name, up to 20 a call",
      ],
      [
        "elb",
        "DescribeLoadBalancers",
        "a Classic Load Balancer of a Service, by the name Kubernetes gives it",
        "as the target groups' calls, for a Service with a Classic Load Balancer",
      ],
      [
        "elb",
        "DescribeInstanceHealth",
        "the health of a Classic Load Balancer's instances",
        "as DescribeTargetHealth, for a Service with a Classic Load Balancer",
      ],
      [
        "elb",
        "DescribeTags",
        "the tags that prove a Classic Load Balancer belongs to this cluster",
        "once for each Classic Load Balancer found, up to 20 a call",
      ],
    ] as const
  ).map(
    ([service, action, what, when]): CloudOperation => ({
      id: `${service}:${action}`,
      cloud: "aws",
      permission: `elasticloadbalancing:${action}`,
      purposes: ["load-balancers"],
      for: what,
      when,
      match: { kind: "aws-query", service, action },
    }),
  ),
  {
    id: "sts:AssumeRole",
    cloud: "aws",
    permission: "sts:AssumeRole",
    purposes: ["credentials"],
    for: "the role the kubeconfig's `aws eks get-token --role-arn` assumes, or a profile's `role_arn`",
    when: "when the credentials are needed and the last ones expired",
    match: { kind: "aws-query", service: "sts", action: "AssumeRole" },
  },
  {
    id: "sts:AssumeRoleWithWebIdentity",
    cloud: "aws",
    permission: "sts:AssumeRoleWithWebIdentity",
    purposes: ["credentials"],
    for: "the role of a profile with a web identity token file",
    when: "when the credentials are needed and the last ones expired",
    match: { kind: "aws-query", service: "sts", action: "AssumeRoleWithWebIdentity" },
  },
  {
    id: "sso-oidc:CreateToken",
    cloud: "aws",
    permission: "the profile's SSO session",
    purposes: ["credentials"],
    for: "refreshing the token of an SSO session, as the AWS CLI does",
    when: "when the SSO session's token is about to expire",
    match: {
      kind: "http",
      methods: ["POST"],
      host: /^oidc\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/,
      path: /^\/token$/,
    },
  },
  {
    id: "signin:CreateOAuth2Token",
    cloud: "aws",
    permission: "the profile's console sign-in session",
    purposes: ["credentials"],
    for: "the credentials of a profile signed in with `aws login`",
    when: "when the credentials are needed and the last ones expired",
    match: {
      kind: "http",
      methods: ["POST"],
      host: /^([a-z0-9-]+\.)?signin\.(aws\.amazon\.com|amazonaws\.com(\.cn)?)$/,
      path: /^\/.*$/,
    },
  },
  {
    id: "sso:GetRoleCredentials",
    cloud: "aws",
    permission: "the profile's SSO permission set",
    purposes: ["credentials"],
    for: "the credentials of an IAM Identity Center (SSO) profile",
    when: "when the credentials are needed and the last ones expired",
    match: {
      kind: "http",
      methods: ["GET"],
      host: /^portal\.sso\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/,
      path: /^\/federation\/credentials$/,
    },
  },
  {
    id: "container.clusters.get",
    cloud: "gcp",
    permission: "container.clusters.get",
    purposes: ["identity", "posture", "history", "managed-prometheus", "upgrade-insights", "audit-log"],
    for: "the identity check (the cluster's endpoint), which metrics are on, and the configuration for the posture checks",
    when: "once per connection, before any other call, and with the posture checks",
    match: googleApi("container.googleapis.com", new RegExp(`^${gkeCluster}$`)),
  },
  {
    id: "container.clusters.list",
    cloud: "gcp",
    permission: "container.clusters.list",
    purposes: ["identity"],
    for: "finding the cluster by its endpoint in its project, when the kubeconfig's names do not say which it is",
    when: "once per connection, only for a renamed context",
    match: googleApi("container.googleapis.com", new RegExp(`^/v1/projects/${segment}/locations/-/clusters$`)),
  },
  {
    id: "container.clusters.fetchClusterUpgradeInfo",
    cloud: "gcp",
    permission: "container.clusters.get",
    purposes: ["posture"],
    for: "the end of standard and extended support, and whether auto-upgrade is paused and why",
    when: "with the posture checks",
    match: googleApi("container.googleapis.com", new RegExp(`^${gkeCluster}:fetchClusterUpgradeInfo$`)),
  },
  {
    id: "container.nodePools.list",
    cloud: "gcp",
    permission: "container.clusters.get",
    purposes: ["posture"],
    for: "the node pools' versions, auto-upgrade and status",
    when: "with the posture checks",
    match: googleApi("container.googleapis.com", new RegExp(`^${gkeCluster}/nodePools$`)),
  },
  {
    id: "recommender.insights.list",
    cloud: "gcp",
    permission: "recommender.containerDiagnosisInsights.list",
    purposes: ["upgrade-insights"],
    for: "GKE deprecation insights: deprecated APIs still called, with the clients that call them",
    when: "when Upgrade preflight runs",
    match: googleApi(
      "recommender.googleapis.com",
      new RegExp(
        `^/v1/projects/${segment}/locations/${segment}/insightTypes/google\\.container\\.DiagnosisInsight/insights$`,
      ),
    ),
  },
  {
    id: "monitoring.prometheus.query",
    cloud: "gcp",
    permission: "monitoring.timeSeries.list",
    purposes: ["history", "managed-prometheus"],
    billing: { unit: "series", usdPerUnit: 0.5 / 1e6, price: "$0.50 per million time series returned" },
    for: "control-plane history, from the PromQL API of Cloud Monitoring",
    when: "when the Control plane page opens or changes range, and every 2 minutes while it is open",
    match: googleApi(
      "monitoring.googleapis.com",
      new RegExp(`^/v1/projects/${segment}/location/global/prometheus/api/v1/(query|query_range)$`),
      ["GET", "POST"],
    ),
  },
  {
    id: "compute.networkEndpointGroups.listNetworkEndpoints",
    cloud: "gcp",
    permission: "compute.networkEndpointGroups.get",
    purposes: ["load-balancers"],
    for: "the health of a network endpoint group's endpoints (container-native load balancing)",
    when: "every 30 seconds while a load balancer's details are open, and every 10 minutes for the ones the checks find suspicious, at most 50 a sweep",
    match: googleApi(
      "compute.googleapis.com",
      new RegExp(
        `^/compute/v1/projects/${segment}/zones/${segment}/networkEndpointGroups/${segment}/listNetworkEndpoints$`,
      ),
      ["POST"],
    ),
  },
  {
    id: "compute.backendServices.get",
    cloud: "gcp",
    permission: "compute.backendServices.get",
    purposes: ["load-balancers"],
    for: "the backend groups of a load balancer's backend service",
    when: "for a backend service whose groups are not known yet; kept for an hour",
    match: googleApi(
      "compute.googleapis.com",
      new RegExp(`^/compute/v1/projects/${segment}/global/backendServices/${segment}$`),
    ),
  },
  {
    id: "compute.regionBackendServices.get",
    cloud: "gcp",
    permission: "compute.regionBackendServices.get",
    purposes: ["load-balancers"],
    for: "the backend groups of a regional backend service",
    when: "for a backend service whose groups are not known yet; kept for an hour",
    match: googleApi(
      "compute.googleapis.com",
      new RegExp(`^/compute/v1/projects/${segment}/regions/${segment}/backendServices/${segment}$`),
    ),
  },
  {
    id: "compute.backendServices.getHealth",
    cloud: "gcp",
    permission: "compute.backendServices.get",
    purposes: ["load-balancers"],
    for: "the health of a backend service's backends in one group",
    when: "as listNetworkEndpoints, once per backend group",
    match: googleApi(
      "compute.googleapis.com",
      new RegExp(`^/compute/v1/projects/${segment}/global/backendServices/${segment}/getHealth$`),
      ["POST"],
    ),
  },
  {
    id: "compute.regionBackendServices.getHealth",
    cloud: "gcp",
    permission: "compute.regionBackendServices.get",
    purposes: ["load-balancers"],
    for: "the health of a regional backend service's backends in one group",
    when: "as listNetworkEndpoints, once per backend group",
    match: googleApi(
      "compute.googleapis.com",
      new RegExp(`^/compute/v1/projects/${segment}/regions/${segment}/backendServices/${segment}/getHealth$`),
      ["POST"],
    ),
  },
  {
    id: "logging.entries.list",
    cloud: "gcp",
    permission: "logging.logEntries.list",
    purposes: ["audit-log"],
    for: "the cluster's Admin Activity audit log, for one object and one window",
    when: "when a timeline asks, with the audit log switched on",
    planned: true,
    match: googleApi("logging.googleapis.com", /^\/v2\/entries:list$/, ["POST"]),
  },
  {
    id: "Microsoft.ContainerService/managedClusters/read",
    cloud: "azure",
    permission: "Microsoft.ContainerService/managedClusters/read",
    purposes: ["identity", "posture"],
    for: "the identity check (the cluster's FQDN) and its configuration",
    when: "once per connection",
    planned: true,
    match: {
      kind: "http",
      methods: ["GET"],
      host: /^management\.azure\.com$/,
      path: /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.ContainerService\/managedClusters\/[^/]+$/i,
    },
  },
  {
    id: "Microsoft.Insights/metrics/read",
    cloud: "azure",
    permission: "Microsoft.Insights/metrics/read",
    purposes: ["history"],
    billing: { unit: "request", usdPerUnit: perThousand(0.01), price: "$0.01 per 1,000 API calls" },
    for: "control-plane history from Azure Monitor",
    when: "as control-plane history",
    planned: true,
    match: {
      kind: "http",
      methods: ["GET"],
      host: /^management\.azure\.com$/,
      path: /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.ContainerService\/managedClusters\/[^/]+\/providers\/Microsoft\.Insights\/metrics$/i,
    },
  },
];

export const cloudOperationById: ReadonlyMap<string, CloudOperation> = new Map(
  cloudOperations.map((operation) => [operation.id, operation]),
);

export const findAwsSdkOperation = (client: string, command: string): CloudOperation | undefined =>
  cloudOperations.find(({ match }) => match.kind === "aws-sdk" && match.client === client && match.command === command);

export const findAwsQueryOperation = (service: string, action: string): CloudOperation | undefined =>
  cloudOperations.find(
    ({ match }) => match.kind === "aws-query" && match.service === service && match.action === action,
  );

/** The operation a REST request is, from its method and URL; undefined for anything not on the list. */
export const findHttpOperation = (method: string, url: string): CloudOperation | undefined => {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== "https:") {
    return undefined;
  }

  const upper = method.toUpperCase();

  return cloudOperations.find(
    ({ match }) =>
      match.kind === "http" &&
      match.methods.includes(upper) &&
      match.host.test(parsed.hostname.toLowerCase()) &&
      match.path.test(parsed.pathname),
  );
};

/** What a number of units of an operation costs, in US dollars; 0 for a free one. */
export const costOfUnits = (operation: CloudOperation, units: number): number =>
  operation.billing ? Math.max(0, units) * operation.billing.usdPerUnit : 0;
