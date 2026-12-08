/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// The reachability evaluator's view of the cluster: what it needs of pods, namespaces and the
// policies of each kind, plain data that crosses to a Web Worker as it is.

export type Labels = Readonly<Record<string, string>>;

export type Protocol = "TCP" | "UDP" | "SCTP";

export interface ContainerPort {
  readonly name?: string;
  readonly port: number;
  readonly protocol: Protocol;
}

/**
 * A pod, or a pod that may not exist, given by its namespace and labels: "a pod in team-a with
 * app=web". Its policies follow from those alone.
 */
export interface PodEndpoint {
  readonly type: "pod";
  readonly namespace: string;
  /** Unset for a pod given by its labels only. */
  readonly name?: string;
  readonly labels: Labels;
  readonly ips: readonly string[];
  /** The ports its containers declare, which named ports resolve to. */
  readonly ports: readonly ContainerPort[];
  readonly serviceAccount?: string;
  /** A pod on the node's network is not subject to NetworkPolicy. */
  readonly hostNetwork?: boolean;
}

/** An address or range outside the pods: a CIDR or a single IP. */
export interface ExternalEndpoint {
  readonly type: "external";
  readonly cidr: string;
}

export type Endpoint = PodEndpoint | ExternalEndpoint;

export interface PortQuery {
  readonly protocol: Protocol;
  /** Unset: no port was given, so only rules that allow every port of the protocol count. */
  readonly port?: number;
}

export type PolicyKind =
  | "NetworkPolicy"
  | "AdminNetworkPolicy"
  | "BaselineAdminNetworkPolicy"
  | "CiliumNetworkPolicy"
  | "CiliumClusterwideNetworkPolicy"
  | "CalicoNetworkPolicy"
  | "CalicoGlobalNetworkPolicy";

export interface PolicyRef {
  readonly kind: PolicyKind;
  readonly name: string;
  readonly namespace?: string;
}

/** The policies of every kind the cluster serves, as read: each object's metadata and spec. */
export interface PolicyObjects {
  readonly networkPolicies: readonly RawPolicy[];
  readonly adminNetworkPolicies?: readonly RawPolicy[];
  readonly baselineAdminNetworkPolicies?: readonly RawPolicy[];
  readonly ciliumNetworkPolicies?: readonly RawPolicy[];
  readonly ciliumClusterwideNetworkPolicies?: readonly RawPolicy[];
  readonly calicoNetworkPolicies?: readonly RawPolicy[];
  readonly calicoGlobalNetworkPolicies?: readonly RawPolicy[];
}

export interface RawPolicy {
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec?: any;
  /** CiliumNetworkPolicy may carry several specs. */
  readonly specs?: any;
}

export const policyKey = (ref: PolicyRef) => `${ref.kind}:${ref.namespace ?? ""}/${ref.name}`;

export const policyKindLabels: Record<PolicyKind, string> = {
  NetworkPolicy: "NetworkPolicy",
  AdminNetworkPolicy: "AdminNetworkPolicy",
  BaselineAdminNetworkPolicy: "BaselineAdminNetworkPolicy",
  CiliumNetworkPolicy: "CiliumNetworkPolicy",
  CiliumClusterwideNetworkPolicy: "CiliumClusterwideNetworkPolicy",
  CalicoNetworkPolicy: "Calico NetworkPolicy",
  CalicoGlobalNetworkPolicy: "Calico GlobalNetworkPolicy",
};

export const describePolicyRef = (ref: PolicyRef) =>
  `${policyKindLabels[ref.kind]} ${ref.namespace ? `${ref.namespace}/` : ""}${ref.name}`;

export const describeEndpoint = (endpoint: Endpoint) => {
  if (endpoint.type === "external") return endpoint.cidr;

  if (endpoint.name) return `${endpoint.namespace}/${endpoint.name}`;

  const labels = Object.entries(endpoint.labels).map(([key, value]) => `${key}=${value}`);

  return labels.length ? `a pod in ${endpoint.namespace} with ${labels.join(", ")}` : `a pod in ${endpoint.namespace}`;
};

export const describePort = (query: PortQuery) =>
  query.port === undefined ? query.protocol : `${query.protocol} ${query.port}`;
