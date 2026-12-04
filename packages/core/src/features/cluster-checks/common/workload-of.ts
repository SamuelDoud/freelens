/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeObject } from "@freelensapp/kube-object";

import type { WorkloadRef } from "./finding";

export const workloadKinds = new Set(["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob", "ReplicaSet"]);

/**
 * The workload an object belongs to, from its owner references alone: the checks do not load
 * ReplicaSets. A ReplicaSet of a Deployment is named after it with the pod template hash, which its
 * pods carry as a label, so a pod's Deployment is its ReplicaSet's name without that suffix.
 */
export const workloadOf = (object: KubeObject): WorkloadRef | undefined => {
  const owner =
    object.metadata.ownerReferences?.find((reference) => reference.controller) ?? object.metadata.ownerReferences?.[0];

  if (!owner || !workloadKinds.has(owner.kind)) {
    return undefined;
  }

  if (owner.kind === "ReplicaSet") {
    const hash = object.metadata.labels?.["pod-template-hash"];

    return hash && owner.name.endsWith(`-${hash}`)
      ? { kind: "Deployment", name: owner.name.slice(0, -(hash.length + 1)) }
      : { kind: "ReplicaSet", name: owner.name };
  }

  return { kind: owner.kind, name: owner.name };
};
