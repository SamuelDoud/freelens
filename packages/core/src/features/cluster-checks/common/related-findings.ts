/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { Finding } from "./finding";

/** The object as the details panel knows it. */
export interface DetailsTarget {
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly uid: string;
}

const workloadKinds = new Set(["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob", "ReplicaSet"]);

/**
 * The findings an object's details show: its own; for a workload, also those of what it owns, such
 * as the pods of a Deployment; for a namespace, every finding in it.
 */
export const relatedFindings = (target: DetailsTarget, findings: readonly Finding[]): Finding[] => {
  if (target.kind === "Namespace") {
    return findings.filter((finding) => finding.namespace === target.name || finding.uid === target.uid);
  }

  return findings.filter(
    (finding) =>
      finding.uid === target.uid ||
      (workloadKinds.has(target.kind) &&
        finding.namespace === target.namespace &&
        finding.owner?.kind === target.kind &&
        finding.owner.name === target.name),
  );
};
