/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { PolicyKind, PolicyObjects } from "./model";

/** A policy kind beside NetworkPolicy, read when the cluster serves it, in the first of its groups it serves. */
export interface OptionalPolicyKind {
  readonly field: Exclude<keyof PolicyObjects, "networkPolicies">;
  readonly kind: PolicyKind;
  readonly groups: readonly string[];
  readonly plural: string;
  readonly namespaced: boolean;
}

export const optionalPolicyKinds: readonly OptionalPolicyKind[] = [
  {
    field: "adminNetworkPolicies",
    kind: "AdminNetworkPolicy",
    groups: ["policy.networking.k8s.io"],
    plural: "adminnetworkpolicies",
    namespaced: false,
  },
  {
    field: "baselineAdminNetworkPolicies",
    kind: "BaselineAdminNetworkPolicy",
    groups: ["policy.networking.k8s.io"],
    plural: "baselineadminnetworkpolicies",
    namespaced: false,
  },
  {
    field: "ciliumNetworkPolicies",
    kind: "CiliumNetworkPolicy",
    groups: ["cilium.io"],
    plural: "ciliumnetworkpolicies",
    namespaced: true,
  },
  {
    field: "ciliumClusterwideNetworkPolicies",
    kind: "CiliumClusterwideNetworkPolicy",
    groups: ["cilium.io"],
    plural: "ciliumclusterwidenetworkpolicies",
    namespaced: false,
  },
  {
    field: "calicoNetworkPolicies",
    kind: "CalicoNetworkPolicy",
    groups: ["projectcalico.org", "crd.projectcalico.org"],
    plural: "networkpolicies",
    namespaced: true,
  },
  {
    field: "calicoGlobalNetworkPolicies",
    kind: "CalicoGlobalNetworkPolicy",
    groups: ["projectcalico.org", "crd.projectcalico.org"],
    plural: "globalnetworkpolicies",
    namespaced: false,
  },
];

/** Policy kinds the evaluator recognizes but does not evaluate: named on every answer when served. */
export const unevaluatedPolicyKinds: readonly {
  readonly kind: string;
  readonly group: string;
  readonly plural: string;
}[] = [{ kind: "ClusterNetworkPolicy", group: "policy.networking.k8s.io", plural: "clusternetworkpolicies" }];
