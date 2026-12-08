/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { PermissionRequirement, RbacRule } from "./provider";

const list = (values: readonly string[]) => `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;

const ruleYaml = (rule: RbacRule) =>
  [
    rule.nonResourceURLs ? `  - nonResourceURLs: ${list(rule.nonResourceURLs)}` : undefined,
    rule.apiGroups ? `  - apiGroups: ${list(rule.apiGroups)}` : undefined,
    rule.resources ? `    resources: ${list(rule.resources)}` : undefined,
    `    verbs: ${list(rule.verbs)}`,
  ]
    .filter(Boolean)
    .join("\n");

/**
 * A ClusterRole with the RBAC rules of the permissions, and a binding to fill in, as YAML to copy.
 * Cloud permissions are left out: they are granted in the cloud, not in the cluster.
 */
export const rbacFixYaml = (permissions: readonly PermissionRequirement[]): string => {
  const rules = permissions.flatMap((permission) => (permission.kind === "rbac" ? [permission.rule] : []));

  return [
    "apiVersion: rbac.authorization.k8s.io/v1",
    "kind: ClusterRole",
    "metadata:",
    "  name: freelens-control-plane-viewer",
    "rules:",
    ...rules.map(ruleYaml),
    "---",
    "apiVersion: rbac.authorization.k8s.io/v1",
    "kind: ClusterRoleBinding",
    "metadata:",
    "  name: freelens-control-plane-viewer",
    "roleRef:",
    "  apiGroup: rbac.authorization.k8s.io",
    "  kind: ClusterRole",
    "  name: freelens-control-plane-viewer",
    "subjects:",
    "  - apiGroup: rbac.authorization.k8s.io",
    "    kind: User # or Group",
    "    name: <your user name>",
  ].join("\n");
};
