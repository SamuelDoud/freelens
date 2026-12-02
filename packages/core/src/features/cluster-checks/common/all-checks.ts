/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { certificateChecks } from "./checks/certificates";
import { configChecks, storageChecks } from "./checks/config";
import { hygieneChecks } from "./checks/hygiene";
import { networkChecks } from "./checks/network";
import { nodeChecks } from "./checks/nodes";
import { podChecks } from "./checks/pods";
import { referenceChecks } from "./checks/references";
import { workloadChecks } from "./checks/workloads";
import { checkSeverities } from "./finding";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckInputs, CheckSeverity, Finding } from "./finding";

/** The checks built into Freelens. */
export const builtinChecks: readonly CheckDefinition[] = [
  ...podChecks,
  ...nodeChecks,
  ...workloadChecks,
  ...networkChecks,
  ...storageChecks,
  ...configChecks,
  ...referenceChecks,
  ...certificateChecks,
  ...hygieneChecks,
];

export const builtinCheckById = new Map(builtinChecks.map((check) => [check.id, check]));

/** How a check went in one run, beyond its findings. */
export interface CheckRunStats {
  readonly ms: number;
  /** The objects the check could not be evaluated for, with the first few messages. */
  readonly errorCount: number;
  readonly errors: readonly string[];
}

export interface CheckResults {
  readonly findings: Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
}

const errorsKept = 5;

/** Runs the checks: their findings most severe first, then by kind, namespace and name, and how each went. */
export const runChecksDetailed = (
  inputs: CheckInputs,
  checks: readonly CheckDefinition[] = builtinChecks,
): CheckResults => {
  const stats = new Map<string, CheckRunStats>();
  const findings = checks.flatMap((check) => {
    const errors: string[] = [];
    let errorCount = 0;
    const started = performance.now();
    const found = check.run(
      inputs,
      (object: KubeObject, message: string, severity: CheckSeverity = check.severity) => ({
        checkId: check.id,
        severity,
        kind: object.kind,
        name: object.metadata.name,
        namespace: object.metadata.namespace,
        uid: object.metadata.uid ?? object.selfLink,
        selfLink: object.selfLink,
        message,
      }),
      (object, message) => {
        errorCount++;

        if (errors.length < errorsKept) {
          const namespace = object.metadata.namespace ? `${object.metadata.namespace}/` : "";

          errors.push(`${object.kind} ${namespace}${object.metadata.name}: ${message}`);
        }
      },
    );

    stats.set(check.id, { ms: performance.now() - started, errorCount, errors });

    return found;
  });
  const rank = (finding: Finding) => checkSeverities.indexOf(finding.severity);

  findings.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      left.kind.localeCompare(right.kind) ||
      (left.namespace ?? "").localeCompare(right.namespace ?? "") ||
      left.name.localeCompare(right.name),
  );

  return { findings, stats };
};

/** Runs the checks: their findings, most severe first, then by kind, namespace and name. */
export const runChecks = (inputs: CheckInputs, checks: readonly CheckDefinition[] = builtinChecks): Finding[] =>
  runChecksDetailed(inputs, checks).findings;
