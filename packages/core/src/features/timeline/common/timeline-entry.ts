/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export const timelineEntryKinds = [
  "rollout",
  "scale",
  "config",
  "helm",
  "change",
  "restart",
  "oom",
  "event",
  "node",
  "created",
  "deleted",
  "other",
] as const;

export type TimelineEntryKind = (typeof timelineEntryKinds)[number];

export const timelineSeverities = ["info", "warning", "critical"] as const;

export type TimelineSeverity = (typeof timelineSeverities)[number];

export interface TimelineObjectRef {
  readonly apiVersion: string;
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
  readonly uid?: string;
}

/**
 * One thing that changed or went wrong. The in-cluster Freelens server returns the same JSON from
 * `GET /freelens/v1/timeline`.
 *
 * The id is the same whichever side built the entry, so that the app and the server merge their
 * entries by it:
 *
 * - `rollout:<owner uid>:<revision>`: a revision of a Deployment (its ReplicaSet), StatefulSet or
 *   DaemonSet (its ControllerRevision);
 * - `job:<job uid>`: a Job a CronJob started;
 * - `event:<event uid>`: an Event object;
 * - `change:<change record id>`: a Freelens change record;
 * - `restart:<pod uid>:<container>:<finishedAt>`: a container that terminated (`oom` kind or `restart`);
 * - `helm:<namespace>/<release>:<revision>`: a revision of a Helm release;
 * - `config:<object uid>:<time>`: a write to the data of a ConfigMap or Secret;
 * - `scale:<object uid>:<time>`: a write to the replicas, or an HPA's last scale;
 * - `condition:<object uid>:<type>:<lastTransitionTime>`: a condition of a workload, HPA or node;
 * - `cordon:<node name>:<time>`: a node marked unschedulable;
 * - `created:<object uid>`.
 */
export interface TimelineEntry {
  readonly id: string;
  /** ISO 8601. */
  readonly time: string;
  readonly kind: TimelineEntryKind;
  readonly severity: TimelineSeverity;
  readonly object: TimelineObjectRef;
  /** One line, plain. */
  readonly summary: string;
  /** More lines, such as "image a → b" or a unified diff. */
  readonly detail?: string;
  /** Who made the change, when known. */
  readonly actor?: string;
  readonly source: "cluster" | "server" | "freelens";
  /** How many times it happened, for an Event that repeated. Not part of the server's contract. */
  readonly count?: number;
}

/** The time range a timeline covers, in epoch milliseconds. */
export interface TimelineWindow {
  readonly since: number;
  readonly until: number;
}

export const timeOf = (entry: Pick<TimelineEntry, "time">) => Date.parse(entry.time) || 0;

export const isInWindow = (time: number, window: TimelineWindow) =>
  Number.isFinite(time) && time >= window.since && time <= window.until;

/** Newest first; ties keep a stable order by id. */
export const byNewestFirst = (left: TimelineEntry, right: TimelineEntry) =>
  timeOf(right) - timeOf(left) || left.id.localeCompare(right.id);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionalString = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);

/** An entry read from the server, or undefined when it is not one. */
export const readTimelineEntry = (value: unknown): TimelineEntry | undefined => {
  if (!isObject(value) || !isObject(value.object)) {
    return undefined;
  }

  const { id, time, kind, severity, summary, object } = value;

  if (
    typeof id !== "string" ||
    typeof time !== "string" ||
    !Number.isFinite(Date.parse(time)) ||
    typeof summary !== "string" ||
    typeof object.kind !== "string" ||
    typeof object.name !== "string"
  ) {
    return undefined;
  }

  return {
    id,
    time,
    kind: timelineEntryKinds.includes(kind as TimelineEntryKind) ? (kind as TimelineEntryKind) : "other",
    severity: timelineSeverities.includes(severity as TimelineSeverity) ? (severity as TimelineSeverity) : "info",
    object: {
      apiVersion: optionalString(object.apiVersion) ?? "",
      kind: object.kind,
      namespace: optionalString(object.namespace),
      name: object.name,
      uid: optionalString(object.uid),
    },
    summary,
    detail: optionalString(value.detail),
    actor: optionalString(value.actor),
    source: value.source === "freelens" ? "freelens" : value.source === "cluster" ? "cluster" : "server",
  };
};

/**
 * The entries of several sources, each id once, newest first. Of two entries with one id the one
 * that says more wins: the detail and the actor of either are kept.
 */
export const mergeTimelineEntries = (...lists: readonly (readonly TimelineEntry[])[]): TimelineEntry[] => {
  const byId = new Map<string, TimelineEntry>();

  for (const list of lists) {
    for (const entry of list) {
      const known = byId.get(entry.id);

      byId.set(
        entry.id,
        known
          ? {
              ...known,
              detail: known.detail ?? entry.detail,
              actor: known.actor ?? entry.actor,
              count:
                Math.max(known.count ?? 1, entry.count ?? 1) > 1
                  ? Math.max(known.count ?? 1, entry.count ?? 1)
                  : undefined,
            }
          : entry,
      );
    }
  }

  return [...byId.values()].sort(byNewestFirst);
};

/** "Deployment shop/payments". */
export const describeObject = (object: Pick<TimelineObjectRef, "kind" | "namespace" | "name">) =>
  `${object.kind} ${object.namespace ? `${object.namespace}/` : ""}${object.name}`;

/** The kinds of entries that record a change someone or something made, rather than a symptom. */
export const changeKinds: ReadonlySet<TimelineEntryKind> = new Set([
  "rollout",
  "scale",
  "config",
  "helm",
  "change",
  "created",
  "deleted",
]);

/**
 * Whether an entry is a change someone or something made. A stalled rollout or an autoscaler that
 * cannot scale is a symptom; a Freelens change or a Helm release is a change however it ended.
 */
export const isChange = (entry: TimelineEntry) =>
  changeKinds.has(entry.kind) && (entry.severity === "info" || entry.kind === "change" || entry.kind === "helm");

/** Whether an entry is a symptom: something went wrong, rather than changed. */
export const isProblem = (entry: TimelineEntry) => entry.severity !== "info" && !isChange(entry);
