/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

export type CheckSeverity = "critical" | "warning" | "info";

export const checkSeverities: readonly CheckSeverity[] = ["critical", "warning", "info"];

/** What a check found about one object. */
export interface Finding {
  readonly checkId: string;
  readonly severity: CheckSeverity;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly uid: string;
  readonly selfLink: string;
  /** What is wrong, about this object. */
  readonly message: string;
}

/** The objects the checks read: whatever the cluster frame's stores hold. */
export interface CheckInputs {
  readonly pods: readonly KubeObject[];
  readonly services: readonly KubeObject[];
  readonly ingresses: readonly KubeObject[];
  readonly ingressClasses: readonly KubeObject[];
  readonly persistentVolumeClaims: readonly KubeObject[];
  readonly nodes: readonly KubeObject[];
  readonly deployments: readonly KubeObject[];
  readonly statefulSets: readonly KubeObject[];
  readonly cronJobs: readonly KubeObject[];
  readonly horizontalPodAutoscalers: readonly KubeObject[];
  readonly podDisruptionBudgets: readonly KubeObject[];
  readonly networkPolicies: readonly KubeObject[];
  readonly validatingWebhookConfigurations: readonly KubeObject[];
  readonly mutatingWebhookConfigurations: readonly KubeObject[];
  /** The current time, so that a check of how long something lasted is a pure function. */
  readonly now: number;
}

/** One rule: what it looks for, why it matters, how to fix it, and the findings it gives. */
export interface CheckDefinition {
  readonly id: string;
  readonly title: string;
  readonly severity: CheckSeverity;
  /** Why it matters and what usually fixes it, for the user who reads the finding. */
  readonly remedy: string;
  /** `severity` overrides the check's for one finding, such as a webhook that cannot block anything. */
  readonly run: (
    inputs: CheckInputs,
    finding: (object: KubeObject, message: string, severity?: CheckSeverity) => Finding,
  ) => Finding[];
}
