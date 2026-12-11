/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { certificateChecks } from "./checks/certificates";
import { cloudPostureChecks } from "./checks/cloud-posture";
import { configChecks, storageChecks } from "./checks/config";
import { gpuChecks } from "./checks/gpus";
import { hygieneChecks } from "./checks/hygiene";
import { loadBalancerChecks } from "./checks/load-balancers";
import { networkChecks } from "./checks/network";
import { nodeChecks } from "./checks/nodes";
import { podChecks } from "./checks/pods";
import { referenceChecks } from "./checks/references";
import { workloadChecks } from "./checks/workloads";
import { CheckGovernor } from "./custom/check-governor";
import { checkSeverities } from "./finding";
import { policyReportChecks } from "./policy-reports/policy-report-check";
import { vulnerabilityChecks } from "./vulnerabilities/image-rows";
import { workloadOf } from "./workload-of";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckReuse } from "./check-reuse";
import type { CheckDefinition, CheckInputs, CheckSeverity, Finding } from "./finding";

/** The checks built into Freelens. */
export const builtinChecks: readonly CheckDefinition[] = [
  ...podChecks,
  ...nodeChecks,
  ...gpuChecks,
  ...workloadChecks,
  ...networkChecks,
  ...loadBalancerChecks,
  ...storageChecks,
  ...configChecks,
  ...referenceChecks,
  ...certificateChecks,
  ...hygieneChecks,
  ...vulnerabilityChecks,
  ...policyReportChecks,
  ...cloudPostureChecks,
];

export const builtinCheckById = new Map(builtinChecks.map((check) => [check.id, check]));

/** How a check went in one run, beyond its findings. */
export interface CheckRunStats {
  readonly ms: number;
  /** The objects the check could not be evaluated for, with the first few messages. */
  readonly errorCount: number;
  readonly errors: readonly string[];
  /** Why the check stopped before the end of its objects, when it did: it ran over its budget. */
  readonly stopped?: string;
}

export interface CheckResults {
  readonly findings: Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
}

const errorsKept = 5;

/** Runs one check: its findings, and how it went. */
const runOne = <Inputs extends CheckInputs>(
  inputs: Inputs,
  check: CheckDefinition<Inputs>,
): { found: Finding[]; stats: CheckRunStats } => {
  const errors: string[] = [];
  let errorCount = 0;
  let stopped: string | undefined;
  const started = performance.now();
  const noteError = (object: KubeObject, message: string) => {
    errorCount++;

    if (errors.length < errorsKept) {
      const namespace = object.metadata.namespace ? `${object.metadata.namespace}/` : "";

      errors.push(`${object.kind} ${namespace}${object.metadata.name}: ${message}`);
    }
  };
  let found: Finding[] = [];

  try {
    found = check.run(
      inputs,
      (
        object: KubeObject,
        message: string,
        severity: CheckSeverity = check.severity,
        evidence?: string,
        detail?: string,
      ) => ({
        checkId: check.id,
        severity,
        kind: object.kind,
        name: object.metadata.name,
        namespace: object.metadata.namespace,
        uid: object.metadata.uid ?? object.selfLink,
        selfLink: object.selfLink,
        message,
        evidence,
        detail,
        owner: workloadOf(object),
      }),
      noteError,
      (reason) => {
        stopped ??= reason;
      },
    );
  } catch (error) {
    // One check that throws must not cost the findings of all the others.
    errorCount++;
    errors.push(String(error instanceof Error ? error.message : error));
  }

  const ms = performance.now() - started;

  return { found, stats: { ms, errorCount, errors, ...(stopped !== undefined && { stopped }) } };
};

/**
 * Most severe first, then by kind, namespace and name. By one key per finding compared as plain
 * strings: a cluster can have thousands of findings, and localeCompare on every comparison is slow.
 */
const sortFindings = (findings: Finding[]) => {
  const keyed = findings.map((finding) => ({
    finding,
    key: `${checkSeverities.indexOf(finding.severity)}\0${finding.kind}\0${finding.namespace ?? ""}\0${finding.name}`,
  }));

  keyed.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));

  return keyed.map(({ finding }) => finding);
};

/** Runs the checks: their findings most severe first, then by kind, namespace and name, and how each went. */
export const runChecksDetailed = (
  inputs: CheckInputs,
  checks: readonly CheckDefinition[] = builtinChecks,
): CheckResults => {
  const stats = new Map<string, CheckRunStats>();
  const findings = checks.flatMap((check) => {
    const result = runOne(inputs, check);

    stats.set(check.id, result.stats);

    return result.found;
  });

  return { findings: sortFindings(findings), stats };
};

/** How long the checks run before they give the window a turn, below what a user feels as a freeze. */
const sliceMs = 8;

/**
 * Runs the checks as `runChecksDetailed` does, giving the event loop a turn between checks whenever
 * they have run for a few milliseconds: on a large cluster, a run of every check at once is a freeze.
 * The `governor` pauses the checks of the user that keep running over their budget; `reuse` keeps
 * the result of a check whose inputs did not change since the run before.
 */
export const runChecksSliced = async <Inputs extends CheckInputs>(
  inputs: Inputs,
  checks: readonly CheckDefinition<Inputs>[],
  yieldToEventLoop: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
  governor?: CheckGovernor,
  reuse?: CheckReuse,
): Promise<CheckResults> => {
  const stats = new Map<string, CheckRunStats>();
  const findings: Finding[] = [];
  let sliceStarted = performance.now();

  governor?.beginRun();
  reuse?.beginRun(inputs);

  for (const check of governor?.order(checks) ?? checks) {
    if (performance.now() - sliceStarted > sliceMs) {
      await yieldToEventLoop();
      sliceStarted = performance.now();
    }

    const held = governor?.hold(check);

    if (held !== undefined) {
      stats.set(check.id, { ms: 0, errorCount: 0, errors: [], stopped: held });
      continue;
    }

    const kept = reuse?.reusable(check);

    if (kept) {
      stats.set(check.id, kept.stats);
      for (const finding of kept.found) findings.push(finding);
      continue;
    }

    const result = reuse ? reuse.track(check, (tracked) => runOne(tracked as Inputs, check)) : runOne(inputs, check);

    governor?.settle(check, result.stats);
    stats.set(check.id, result.stats);
    for (const finding of result.found) findings.push(finding);
  }

  await yieldToEventLoop();

  return { findings: sortFindings(findings), stats };
};

/** Runs the checks: their findings, most severe first, then by kind, namespace and name. */
export const runChecks = (inputs: CheckInputs, checks: readonly CheckDefinition[] = builtinChecks): Finding[] =>
  runChecksDetailed(inputs, checks).findings;
