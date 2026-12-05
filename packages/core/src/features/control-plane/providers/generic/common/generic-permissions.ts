/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { PermissionRequirement } from "../../../common/provider";

export const metricsPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { nonResourceURLs: ["/metrics"], verbs: ["get"] },
  for: "the API server's metrics",
};

export const healthPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { nonResourceURLs: ["/livez", "/readyz", "/livez/*", "/readyz/*"], verbs: ["get"] },
  for: "the readiness and liveness checks",
};

export const apfDumpPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { nonResourceURLs: ["/debug/api_priority_and_fairness/*"], verbs: ["get"] },
  for: "the flow-control dump, when the metrics lack flow control",
};

export const leasesPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { apiGroups: ["coordination.k8s.io"], resources: ["leases"], verbs: ["get", "list"] },
  for: "the leader leases and the count of API servers",
};

export const podsPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { apiGroups: [""], resources: ["pods"], verbs: ["list"] },
  for: "the unscheduled pods",
};

export const webhookConfigurationsPermission: PermissionRequirement = {
  kind: "rbac",
  rule: {
    apiGroups: ["admissionregistration.k8s.io"],
    resources: ["validatingwebhookconfigurations", "mutatingwebhookconfigurations"],
    verbs: ["list"],
  },
  for: "the webhooks' failure policy and timeout",
};

export const nodesPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { apiGroups: [""], resources: ["nodes"], verbs: ["list"] },
  for: "the cloud the nodes run on, from one node",
};

export const genericPermissions: readonly PermissionRequirement[] = [
  metricsPermission,
  healthPermission,
  apfDumpPermission,
  leasesPermission,
  podsPermission,
  webhookConfigurationsPermission,
  nodesPermission,
];
