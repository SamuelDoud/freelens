/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { configChecks, storageChecks } from "./checks/config";
import { networkChecks } from "./checks/network";
import { nodeChecks } from "./checks/nodes";
import { podChecks } from "./checks/pods";
import { workloadChecks } from "./checks/workloads";
import { checkSeverities } from "./finding";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckInputs, CheckSeverity, Finding } from "./finding";

export const allChecks: readonly CheckDefinition[] = [
  ...podChecks,
  ...nodeChecks,
  ...workloadChecks,
  ...networkChecks,
  ...storageChecks,
  ...configChecks,
];

export const checkById = new Map(allChecks.map((check) => [check.id, check]));

/** Runs every check, most severe findings first, then by kind, namespace and name. */
export const runChecks = (inputs: CheckInputs, checks: readonly CheckDefinition[] = allChecks): Finding[] => {
  const findings = checks.flatMap((check) =>
    check.run(inputs, (object: KubeObject, message: string, severity: CheckSeverity = check.severity) => ({
      checkId: check.id,
      severity,
      kind: object.kind,
      name: object.metadata.name,
      namespace: object.metadata.namespace,
      uid: object.metadata.uid ?? object.selfLink,
      selfLink: object.selfLink,
      message,
    })),
  );
  const rank = (finding: Finding) => checkSeverities.indexOf(finding.severity);

  return findings.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      left.kind.localeCompare(right.kind) ||
      (left.namespace ?? "").localeCompare(right.namespace ?? "") ||
      left.name.localeCompare(right.name),
  );
};
