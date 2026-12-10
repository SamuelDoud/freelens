/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { GpuFix } from "./view";

const binding = (kind: "Role" | "ClusterRole", name: string, namespace?: string) =>
  [
    "---",
    "apiVersion: rbac.authorization.k8s.io/v1",
    `kind: ${kind}Binding`,
    "metadata:",
    `  name: ${name}`,
    ...(namespace ? [`  namespace: ${namespace}`] : []),
    "roleRef:",
    "  apiGroup: rbac.authorization.k8s.io",
    `  kind: ${kind}`,
    `  name: ${name}`,
    "subjects:",
    "  - apiGroup: rbac.authorization.k8s.io",
    "    kind: User # or Group",
    "    name: <your user name>",
  ].join("\n");

/**
 * Reading an exporter through the API server's proxy needs `get` on `pods/proxy`, which reaches any
 * port of any pod of the namespace: granted in the exporter's namespace only. It cannot be narrowed
 * to the exporter's pods by name, as they are renamed at every rollout.
 */
export const exporterProxyFix = (namespace: string): GpuFix => ({
  text: [
    "apiVersion: rbac.authorization.k8s.io/v1",
    "kind: Role",
    "metadata:",
    "  name: freelens-gpu-metrics-reader",
    `  namespace: ${namespace}`,
    "rules:",
    '  - apiGroups: [""]',
    '    resources: ["pods/proxy"]',
    '    verbs: ["get"]',
    binding("Role", "freelens-gpu-metrics-reader", namespace),
  ].join("\n"),
  note: `It reaches every pod of ${namespace} through the API server: grant it in the exporter's namespace and nowhere else.`,
});

/**
 * Querying a Prometheus that runs in the cluster goes through its Service's proxy; queries are
 * POSTed unless the cluster's settings say GET, so both verbs.
 */
export const prometheusProxyFix = (namespace: string): GpuFix => ({
  text: [
    "apiVersion: rbac.authorization.k8s.io/v1",
    "kind: Role",
    "metadata:",
    "  name: freelens-prometheus-reader",
    `  namespace: ${namespace}`,
    "rules:",
    '  - apiGroups: [""]',
    '    resources: ["services/proxy"]',
    '    verbs: ["get", "create"]',
    binding("Role", "freelens-prometheus-reader", namespace),
  ].join("\n"),
  note: "The same permission lets Freelens show the cluster's other metrics.",
});
