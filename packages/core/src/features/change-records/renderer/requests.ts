/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeTarget } from "../common/change-record";

import type { ChangeAction, ChangeTarget } from "../common/change-record";
import type { ChangeRequest, ChangeWrite, PatchType } from "./change-pipeline";
import type { RawObject } from "./kube-access";

/** A Kubernetes object as the UI has it: a KubeObject, or plain JSON of one. */
export interface ObjectLike {
  readonly kind: string;
  readonly apiVersion: string;
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
    readonly uid?: string;
    readonly resourceVersion?: string;
  };
  readonly selfLink?: string;
}

export const targetOf = (object: ObjectLike): ChangeTarget => ({
  apiVersion: object.apiVersion,
  kind: object.kind,
  ...(object.metadata.namespace ? { namespace: object.metadata.namespace } : {}),
  name: object.metadata.name,
  ...(object.metadata.uid ? { uid: object.metadata.uid } : {}),
});

/** The path of an object: its selfLink when it has one, built from its apiVersion and plural otherwise. */
export const pathOf = (object: ObjectLike, plural?: string) => {
  if (object.selfLink) {
    return object.selfLink;
  }

  if (!plural) {
    throw new Error(`No path for ${describeTarget(targetOf(object))}`);
  }

  const base = object.apiVersion.includes("/") ? `/apis/${object.apiVersion}` : `/api/${object.apiVersion}`;
  const namespace = object.metadata.namespace ? `/namespaces/${encodeURIComponent(object.metadata.namespace)}` : "";

  return `${base}${namespace}/${plural}/${encodeURIComponent(object.metadata.name)}`;
};

export interface ObjectChangeOptions {
  readonly action: ChangeAction;
  readonly summary: string;
  /** The resourceVersion the user saw; the object's own by default. */
  readonly seenResourceVersion?: string;
}

export const deleteChange = (
  object: ObjectLike,
  options: Partial<ObjectChangeOptions> & {
    readonly propagationPolicy?: string;
    readonly gracePeriodSeconds?: number;
  } = {},
): ChangeRequest => {
  const path = pathOf(object);

  return {
    action: options.action ?? "delete",
    target: targetOf(object),
    objectPath: path,
    summary: options.summary ?? `Delete ${describeTarget(targetOf(object))}`,
    seen: object,
    seenResourceVersion: options.seenResourceVersion ?? object.metadata.resourceVersion,
    writes: [
      {
        method: "DELETE",
        path,
        options: {
          propagationPolicy: options.propagationPolicy ?? "Background",
          ...(options.gracePeriodSeconds !== undefined ? { gracePeriodSeconds: options.gracePeriodSeconds } : {}),
        },
      },
    ],
  };
};

export const patchChange = (
  object: ObjectLike,
  patch: unknown,
  patchType: PatchType,
  options: ObjectChangeOptions & { readonly subresource?: string },
): ChangeRequest => {
  const path = pathOf(object);

  return {
    action: options.action,
    target: targetOf(object),
    objectPath: path,
    summary: options.summary,
    seenResourceVersion: options.seenResourceVersion ?? object.metadata.resourceVersion,
    writes: [
      { method: "PATCH", path: options.subresource ? `${path}/${options.subresource}` : path, patchType, body: patch },
    ],
  };
};

export const putChange = (
  object: ObjectLike,
  body: RawObject,
  options: ObjectChangeOptions & { readonly subresource?: string },
): ChangeRequest => {
  const path = pathOf(object);

  return {
    action: options.action,
    target: targetOf(object),
    objectPath: path,
    summary: options.summary,
    seenResourceVersion:
      options.seenResourceVersion ?? body.metadata?.resourceVersion ?? object.metadata.resourceVersion,
    writes: [{ method: "PUT", path: options.subresource ? `${path}/${options.subresource}` : path, body }],
  };
};

/** Creates an object in a collection: `/api/v1/namespaces/a/secrets`. */
export const createChange = (
  collectionPath: string,
  body: RawObject,
  options: Partial<ObjectChangeOptions> = {},
): ChangeRequest => {
  const target: ChangeTarget = {
    apiVersion: String(body.apiVersion ?? ""),
    kind: String(body.kind ?? ""),
    ...(body.metadata?.namespace ? { namespace: body.metadata.namespace } : {}),
    name: String(body.metadata?.name ?? body.metadata?.generateName ?? ""),
  };

  return {
    action: options.action ?? "create",
    target,
    summary: options.summary ?? `Create ${describeTarget(target)}`,
    writes: [{ method: "POST", path: collectionPath, body }],
  };
};

/** "Scale Deployment a/b from 2 to 3 replicas". */
export const scaleChange = (object: ObjectLike, replicas: number, from?: number): ChangeRequest =>
  patchChange(object, { spec: { replicas } }, "merge", {
    action: "scale",
    subresource: "scale",
    summary: `Scale ${describeTarget(targetOf(object))}${from !== undefined ? ` from ${from}` : ""} to ${replicas} replica${replicas === 1 ? "" : "s"}`,
  });

/** What `kubectl rollout restart` does: a new annotation on the pod template. */
export const restartChange = (object: ObjectLike, now: number): ChangeRequest =>
  patchChange(
    object,
    {
      spec: {
        template: { metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": new Date(now).toISOString() } } },
      },
    },
    "strategic",
    { action: "restart", summary: `Restart ${describeTarget(targetOf(object))}` },
  );

export const cordonChange = (node: ObjectLike, schedulable: boolean): ChangeRequest =>
  patchChange(node, { spec: { unschedulable: !schedulable } }, "merge", {
    action: schedulable ? "uncordon" : "cordon",
    summary: `${schedulable ? "Uncordon" : "Cordon"} node ${node.metadata.name}`,
  });

/** Suspends or resumes a CronJob or a Job. */
export const suspendChange = (object: ObjectLike, suspend: boolean): ChangeRequest =>
  patchChange(object, { spec: { suspend } }, "strategic", {
    action: suspend ? "suspend" : "resume",
    summary: `${suspend ? "Suspend" : "Resume"} ${describeTarget(targetOf(object))}`,
  });

const isMirrorPod = (pod: RawObject) => Boolean(pod.metadata?.annotations?.["kubernetes.io/config.mirror"]);
const isDaemonSetPod = (pod: RawObject) =>
  ((pod.metadata?.ownerReferences ?? []) as RawObject[]).some((owner) => owner.kind === "DaemonSet");
const isFinished = (pod: RawObject) => pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed";

/**
 * The pods a drain evicts, as `kubectl drain --ignore-daemonsets --delete-emptydir-data --force`
 * does: every pod on the node but those of DaemonSets, mirror pods and pods that already finished.
 */
export const podsToEvict = (pods: readonly RawObject[]) =>
  pods.filter(
    (pod) => !isMirrorPod(pod) && !isDaemonSetPod(pod) && !isFinished(pod) && !pod.metadata?.deletionTimestamp,
  );

/** Cordons the node, then evicts its pods through the Eviction API, which respects PodDisruptionBudgets. */
export const drainChange = (
  node: ObjectLike & { readonly spec?: RawObject },
  pods: readonly RawObject[],
): ChangeRequest => {
  const path = pathOf(node);
  const evicted = podsToEvict(pods);

  return {
    action: "drain",
    target: targetOf(node),
    objectPath: path,
    summary: `Drain node ${node.metadata.name}: cordon it and evict ${evicted.length} pod${evicted.length === 1 ? "" : "s"}`,
    seen: node,
    seenResourceVersion: node.metadata.resourceVersion,
    writes: [
      { method: "PATCH", path, patchType: "merge", body: { spec: { unschedulable: true } } },
      ...evicted.map(
        (pod): ChangeWrite => ({
          method: "POST",
          path: `/api/v1/namespaces/${encodeURIComponent(pod.metadata.namespace)}/pods/${encodeURIComponent(pod.metadata.name)}/eviction`,
          body: {
            apiVersion: "policy/v1",
            kind: "Eviction",
            metadata: { name: pod.metadata.name, namespace: pod.metadata.namespace },
          },
        }),
      ),
    ],
  };
};
