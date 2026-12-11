/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

import type { CloudPostureReport } from "../../cloud/common/posture";
import type { GpuSignals } from "../../gpus/common/view";
import type { SweepReport } from "../../load-balancers/common/cloud";
import type { CheckSource, CustomCheckSpec, ResourceRef } from "./custom/custom-check";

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
  /**
   * What tells this occurrence from the next one of the same problem, such as when a container was
   * killed: a finding cleared by the user shows again when it changes. The message when undefined.
   */
  readonly evidence?: string;
  /** More for the AI that explains the finding than the one line shows, kept short: a summary, never a whole report. */
  readonly detail?: string;
  /** The workload the object belongs to, such as the Deployment of a pod, to act on all of its findings. */
  readonly owner?: WorkloadRef;
}

export interface WorkloadRef {
  readonly kind: string;
  readonly name: string;
}

/** What identifies a finding when the user clears it: its check, its object and its evidence. */
export const findingKey = (finding: Finding): string =>
  `${finding.checkId}\n${finding.uid}\n${finding.evidence ?? finding.message}`;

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
  readonly configMaps: readonly KubeObject[];
  readonly secrets: readonly KubeObject[];
  readonly daemonSets: readonly KubeObject[];
  /**
   * The lists that loaded; every list when undefined. A check that looks a name up in a list that
   * did not load, for want of permission say, finds nothing rather than a missing object.
   */
  readonly loaded?: ReadonlySet<ListName>;
  /** The objects of any kind, for the checks of the user; nothing of a kind that is not loaded. */
  readonly objectsOf?: (ref: ResourceRef) => readonly KubeObject[];
  /** The cluster's cloud configuration, for the posture checks; undefined for a cluster without a cloud. */
  readonly cloudPosture?: CloudPostureReport;
  /** The GPUs with something to report, for the GPU checks that need metrics; undefined without GPUs or metrics. */
  readonly gpuSignals?: GpuSignals;
  /** What the load-balancer checks need beyond the lists; undefined in a test that is not about them. */
  readonly loadBalancers?: LoadBalancerInputs;
  /** The current time, so that a check of how long something lasted is a pure function. */
  readonly now: number;
}

export interface LoadBalancerInputs {
  /** Whether the cluster serves a kind of a group, from discovery. */
  readonly served: (group: string, kind?: string) => boolean;
  /** The cloud whose credentials are tied to the cluster. */
  readonly cloud?: "aws" | "gcp" | "azure";
  /** The last background read of the suspicious load balancers' cloud side. */
  readonly sweep?: SweepReport;
}

export type ListName = Exclude<
  keyof CheckInputs,
  "objectsOf" | "now" | "loaded" | "cloudPosture" | "gpuSignals" | "loadBalancers"
>;

/** Whether a list loaded, so that an object missing from it is missing from the cluster. */
export const isLoaded = (inputs: CheckInputs, list: ListName): boolean => inputs.loaded?.has(list) ?? true;

export type FindingFactory = (
  object: KubeObject,
  message: string,
  severity?: CheckSeverity,
  evidence?: string,
  detail?: string,
) => Finding;

/** One rule: what it looks for, why it matters, how to fix it, and the findings it gives. */
export interface CheckDefinition<Inputs extends CheckInputs = CheckInputs> {
  readonly id: string;
  readonly title: string;
  readonly severity: CheckSeverity;
  /** Why it matters and what usually fixes it, for the user who reads the finding. */
  readonly remedy: string;
  /** Where it comes from; built in when undefined. */
  readonly source?: CheckSource;
  /** The check as its YAML declares it, for a check of the user. */
  readonly spec?: CustomCheckSpec;
  /** The kinds a check of the user reads, beyond the lists of `CheckInputs`. */
  readonly reads?: readonly ResourceRef[];
  /** Whether the kinds it reads load only while the Checks page is open, because they are large. */
  readonly pageOnly?: boolean;
  /**
   * `severity` overrides the check's for one finding, such as a webhook that cannot block anything;
   * `detail` is kept on the finding for the AI that explains it.
   * `reportError` says that the check could not be evaluated for an object, which is no finding.
   * `reportStopped` says that the check stopped before the end of its objects, and why.
   */
  readonly run: (
    inputs: Inputs,
    finding: FindingFactory,
    reportError?: (object: KubeObject, message: string) => void,
    reportStopped?: (message: string) => void,
  ) => Finding[];
}
