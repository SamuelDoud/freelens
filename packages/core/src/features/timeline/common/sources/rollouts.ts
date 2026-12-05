/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { diffPodTemplates, imagesOf } from "../template-diff";
import { isInWindow } from "../timeline-entry";
import { authorNear, writesTo } from "./managed-fields";
import { isOwnedBy, iso, oneLine, parseTime, refOf } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineObjectRef, TimelineWindow } from "../timeline-entry";

/** A revision a workload keeps: a ReplicaSet of a Deployment, a ControllerRevision of a StatefulSet or DaemonSet. */
export interface WorkloadRevision {
  readonly revision: number;
  readonly name: string;
  readonly created: number;
  /** The pod template; undefined when only the metadata was read. */
  readonly template?: RawObject;
}

export const replicaSetRevision = (replicaSet: RawObject): WorkloadRevision => ({
  revision: Number(replicaSet.metadata?.annotations?.["deployment.kubernetes.io/revision"] ?? 0),
  name: replicaSet.metadata?.name ?? "",
  created: parseTime(replicaSet.metadata?.creationTimestamp),
  template: replicaSet.spec?.template,
});

export const controllerRevision = (revision: RawObject): WorkloadRevision => ({
  revision: Number(revision.revision ?? 0),
  name: revision.metadata?.name ?? "",
  created: parseTime(revision.metadata?.creationTimestamp),
  // A StatefulSet's or DaemonSet's revision is a patch that replaces the template.
  template: revision.data?.spec?.template,
});

/** The revisions of an owner among a list of ReplicaSets or ControllerRevisions, oldest first. */
export const revisionsOwnedBy = (
  ownerUid: string | undefined,
  objects: readonly RawObject[],
  read: (object: RawObject) => WorkloadRevision,
) =>
  objects
    .filter((object) => isOwnedBy(object, ownerUid))
    .map(read)
    .filter((revision) => revision.revision > 0)
    .sort((left, right) => left.revision - right.revision);

const describeChanges = (changes: readonly string[], templatesRead: boolean) =>
  !templatesRead
    ? "the diff was not read"
    : changes.length === 0
      ? "no change to the pod template"
      : `${changes[0]}${changes.length > 1 ? ` (+${changes.length - 1} more)` : ""}`;

/**
 * The rollouts of a workload in the window, from the revisions it keeps: each with what changed in
 * its pod template since the revision before it. A rollback brings an old revision back under a new
 * number; its time is the last write to the workload's template, as the revision itself is old.
 */
export const rolloutEntries = (
  workload: RawObject,
  owner: TimelineObjectRef,
  revisions: readonly WorkloadRevision[],
  window: TimelineWindow,
): TimelineEntry[] => {
  const templateWrites = writesTo(workload, ["spec", "template"]);
  const entries: TimelineEntry[] = [];

  revisions.forEach((revision, index) => {
    const previous = revisions[index - 1];
    const isRollback = previous !== undefined && revision.created < previous.created;
    const time = isRollback ? (templateWrites[0]?.time ?? Number.NaN) : revision.created;

    if (!isInWindow(time, window)) return;

    const templatesRead = previous?.template !== undefined && revision.template !== undefined;
    const changes = previous && templatesRead ? diffPodTemplates(previous.template, revision.template) : [];
    const summary = isRollback
      ? `Rolled back to revision ${revision.revision} (${revision.name}): ${describeChanges(changes, templatesRead)}`
      : previous
        ? `Revision ${revision.revision}: ${describeChanges(changes, templatesRead)}`
        : `Revision ${revision.revision}: ${imagesOf(revision.template) || revision.name}`;

    entries.push({
      id: `rollout:${owner.uid}:${revision.revision}`,
      time: iso(time),
      kind: "rollout",
      severity: "info",
      object: owner,
      summary: oneLine(summary),
      detail: [
        ...changes,
        previous && !revision.template ? "(the templates were not read)" : "",
        `${owner.kind === "Deployment" ? "ReplicaSet" : "ControllerRevision"} ${revision.name}${previous ? `, after revision ${previous.revision}` : ""}`,
      ]
        .filter(Boolean)
        .join("\n"),
      actor: authorNear(templateWrites, time),
      source: "cluster",
    });
  });

  return entries;
};

/**
 * The conditions of a Deployment that say a rollout went wrong, when they turned in the window:
 * a rollout stuck past its deadline, pods the ReplicaSet could not create, not available.
 */
export const workloadConditionEntries = (
  workload: RawObject,
  owner: TimelineObjectRef,
  window: TimelineWindow,
): TimelineEntry[] =>
  ((workload.status?.conditions ?? []) as RawObject[])
    .filter(
      (condition) =>
        (condition.type === "Progressing" && condition.status === "False") ||
        (condition.type === "ReplicaFailure" && condition.status === "True") ||
        (condition.type === "Available" && condition.status === "False"),
    )
    .flatMap((condition) => {
      const time = parseTime(condition.lastTransitionTime ?? condition.lastUpdateTime);

      return isInWindow(time, window)
        ? [
            {
              id: `condition:${owner.uid}:${condition.type}:${iso(time)}`,
              time: iso(time),
              kind: "rollout",
              severity: condition.type === "Available" ? "critical" : "warning",
              object: owner,
              summary: oneLine(
                `${condition.type} ${condition.status}: ${condition.reason ?? ""}${condition.message ? ` — ${condition.message}` : ""}`,
              ),
              source: "cluster",
            } satisfies TimelineEntry,
          ]
        : [];
    });

const jobOutcome = (job: RawObject) => {
  const conditions: RawObject[] = job.status?.conditions ?? [];
  const failed = conditions.find((condition) => condition.type === "Failed" && condition.status === "True");
  const complete = conditions.find((condition) => condition.type === "Complete" && condition.status === "True");

  if (failed) return { label: "failed", severity: "warning" as const, message: failed.message ?? failed.reason };
  if (complete) return { label: "succeeded", severity: "info" as const, message: undefined };
  if (job.status?.active) return { label: "running", severity: "info" as const, message: undefined };

  return { label: "started", severity: "info" as const, message: undefined };
};

/** The Jobs a CronJob started in the window, with how they ended. */
export const cronJobRunEntries = (cronJob: RawObject, jobs: readonly RawObject[], window: TimelineWindow) =>
  jobs
    .filter((job) => isOwnedBy(job, cronJob.metadata?.uid))
    .flatMap((job): TimelineEntry[] => {
      const started = parseTime(job.status?.startTime ?? job.metadata?.creationTimestamp);

      if (!isInWindow(started, window)) return [];

      const finished = parseTime(job.status?.completionTime);
      const outcome = jobOutcome(job);
      const ref = refOf(job, "batch/v1", "Job");
      const took = Number.isFinite(finished) ? ` in ${Math.max(1, Math.round((finished - started) / 1000))} s` : "";

      return [
        {
          id: `job:${ref.uid}`,
          time: iso(started),
          kind: "rollout",
          severity: outcome.severity,
          object: ref,
          summary: oneLine(`Job ${ref.name} ${outcome.label}${took}`),
          detail: outcome.message ? oneLine(outcome.message, 1000) : undefined,
          source: "cluster",
        },
      ];
    });
