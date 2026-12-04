/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isInWindow } from "../timeline-entry";
import { iso, parseTime, refOf } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineWindow } from "../timeline-entry";

/** The last write of one field manager to some fields of an object. */
export interface FieldWrite {
  readonly manager: string;
  readonly time: number;
  readonly subresource?: string;
}

/** The controllers that write the fields as a consequence of another change, not as its author. */
const controllerManagers = new Set(["kube-controller-manager", "kube-scheduler", "kubelet"]);

const touches = (fields: RawObject | undefined, path: readonly string[]): boolean => {
  if (path.length === 0) return true;

  const child = fields?.[`f:${path[0]}`];

  return child !== undefined && touches(child, path.slice(1));
};

/**
 * The managers' last writes to a field, newest first. managedFields keep only each manager's last
 * write, so an earlier write of the same manager is gone.
 */
export const writesTo = (object: RawObject, ...paths: (readonly string[])[]): FieldWrite[] =>
  ((object.metadata?.managedFields ?? []) as RawObject[])
    .filter((entry) => paths.some((path) => touches(entry.fieldsV1, path)))
    .map((entry) => ({
      manager: String(entry.manager ?? "unknown"),
      time: parseTime(entry.time),
      subresource: entry.subresource || undefined,
    }))
    .filter((write) => Number.isFinite(write.time))
    .sort((left, right) => right.time - left.time);

/**
 * The manager that most likely made a change at a time: its last write is within seconds of it, as
 * a controller acts on a write at once. Only a manager's last write is kept, so an older change
 * has no author rather than the wrong one.
 */
export const authorNear = (writes: readonly FieldWrite[], time: number, slackMs = 10_000) =>
  writes
    .filter((write) => !controllerManagers.has(write.manager) && Math.abs(write.time - time) <= slackMs)
    .sort((left, right) => Math.abs(left.time - time) - Math.abs(right.time - time))[0]?.manager;

/**
 * When the data of a ConfigMap or Secret was written in the window, and by which manager. Only the
 * time and the writer: never a value, and for a Secret not even which keys.
 */
export const configDataEntries = (
  object: RawObject,
  kind: "ConfigMap" | "Secret",
  window: TimelineWindow,
): TimelineEntry[] => {
  const ref = refOf(object, "v1", kind);
  const created = parseTime(object.metadata?.creationTimestamp);
  const entries: TimelineEntry[] = [];

  if (isInWindow(created, window)) {
    entries.push({
      id: `created:${ref.uid}`,
      time: iso(created),
      kind: "created",
      severity: "info",
      object: ref,
      summary: `${kind} ${ref.name} created`,
      source: "cluster",
    });
  }

  for (const write of writesTo(object, ["data"], ["binaryData"])) {
    // The write that created the object is the creation, already there.
    if (!isInWindow(write.time, window) || Math.abs(write.time - created) < 2_000) continue;

    entries.push({
      id: `config:${ref.uid}:${iso(write.time)}`,
      time: iso(write.time),
      kind: "config",
      severity: "info",
      object: ref,
      summary: `${kind} ${ref.name} data changed`,
      actor: write.manager,
      source: "cluster",
    });
  }

  return entries;
};

/**
 * The writes of managers that own a workload's replicas and nothing else of its spec: `kubectl
 * scale`, an autoscaler, an edit of the replicas. A manager that owns the whole spec, such as
 * `kubectl apply`, writes the replicas with every change, so its time says nothing about them.
 */
const replicaOnlyWrites = (workload: RawObject): FieldWrite[] =>
  ((workload.metadata?.managedFields ?? []) as RawObject[])
    .filter((entry) => {
      const spec = entry.fieldsV1?.["f:spec"];

      return (
        spec?.["f:replicas"] !== undefined && Object.keys(spec).every((key) => key === "f:replicas" || key === ".")
      );
    })
    .map((entry) => ({
      manager: String(entry.manager ?? "unknown"),
      time: parseTime(entry.time),
      subresource: entry.subresource || undefined,
    }))
    .filter((write) => Number.isFinite(write.time))
    .sort((left, right) => right.time - left.time);

/** Writes to a workload's replicas in the window: by hand, by a tool, or by an autoscaler. */
export const replicaEntries = (workload: RawObject, apiVersion: string, kind: string, window: TimelineWindow) => {
  const ref = refOf(workload, apiVersion, kind);
  const writes = replicaOnlyWrites(workload).filter((write) => isInWindow(write.time, window));

  return writes.map(
    (write, index): TimelineEntry => ({
      id: `scale:${ref.uid}:${iso(write.time)}`,
      time: iso(write.time),
      kind: "scale",
      severity: "info",
      object: ref,
      // Only the newest write is known to have set today's value.
      summary: index === 0 ? `Replicas set to ${workload.spec?.replicas ?? "?"}` : "Replicas changed",
      actor: write.manager,
      source: "cluster",
    }),
  );
};
