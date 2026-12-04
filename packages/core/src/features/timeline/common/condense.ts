/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { messageTemplate } from "./sources/events";
import { byNewestFirst, isChange, isProblem, timeOf } from "./timeline-entry";

import type { TimelineEntry, TimelineSeverity } from "./timeline-entry";

const condensedKinds = new Set(["event", "restart", "oom"]);

const severityRank: Record<TimelineSeverity, number> = { info: 0, warning: 1, critical: 2 };

/** How close an Event must be to a change of the same object to be its echo. */
const echoWindowMs = 2 * 60_000;

/** How much earlier than its rollout an Event may be stamped, the clocks of two components differing. */
const clockSkewMs = 5_000;

/** How long after a rollout the controller's scaling Events still belong to it. */
const rolloutScalingMs = 15 * 60_000;

/** How many scaling steps a rollout's detail lists. */
const listedSteps = 10;

/** How many of a group's members its detail lists. */
const listedMembers = 30;

const groupKey = (entry: TimelineEntry) =>
  [
    entry.kind,
    entry.severity,
    entry.object.kind,
    messageTemplate(entry.object.name),
    messageTemplate(entry.summary),
  ].join("|");

const clock = (entry: TimelineEntry) => entry.time.replace(/\.\d+Z$/, "Z");

/**
 * The entries with repeats folded: Events, restarts and OOM kills of the same template on objects
 * of the same name pattern are one entry, at the first of them, with how many there were. The
 * first one is what tells when the trouble began.
 */
export const condenseEntries = (entries: readonly TimelineEntry[]): TimelineEntry[] => {
  const groups = new Map<string, TimelineEntry[]>();
  const result: TimelineEntry[] = [];

  for (const entry of foldRolloutScaling(entries)) {
    if (!condensedKinds.has(entry.kind)) {
      result.push(entry);
      continue;
    }

    const key = groupKey(entry);
    const group = groups.get(key);

    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }

  for (const [key, members] of groups) {
    if (members.length === 1) {
      result.push(members[0]);
      continue;
    }

    const ordered = [...members].sort((left, right) => timeOf(left) - timeOf(right));
    const first = ordered[0];
    const count = ordered.reduce((sum, member) => sum + (member.count ?? 1), 0);
    const objects = new Set(ordered.map((member) => member.object.uid ?? member.object.name));
    const severity = ordered.reduce<TimelineSeverity>(
      (worst, member) => (severityRank[member.severity] > severityRank[worst] ? member.severity : worst),
      "info",
    );

    result.push({
      ...first,
      id: `group:${key}`,
      severity,
      count,
      summary: `${first.summary}${objects.size > 1 ? ` (on ${objects.size} ${first.object.kind}s)` : ""}`,
      detail: [
        ...ordered
          .slice(0, listedMembers)
          .map(
            (member) =>
              `${clock(member)}  ${member.object.name}  ${member.summary}${member.count ? ` ×${member.count}` : ""}`,
          ),
        ordered.length > listedMembers ? `… and ${ordered.length - listedMembers} more` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }

  return result.sort(byNewestFirst);
};

const isScalingEvent = (entry: TimelineEntry) => entry.kind === "scale" && entry.id.startsWith("event:");

/**
 * A rollout's scaling Events (`ScalingReplicaSet`: up the new ReplicaSet, down the old) are steps
 * of the rollout: they go into its detail rather than each on a line of its own.
 */
const foldRolloutScaling = (entries: readonly TimelineEntry[]): TimelineEntry[] => {
  const rollouts = entries.filter((entry) => entry.kind === "rollout" && entry.id.startsWith("rollout:"));
  const steps = new Map<string, TimelineEntry[]>();
  const rest = entries.filter((entry) => {
    if (!isScalingEvent(entry)) return true;

    const time = timeOf(entry);
    const rollout = rollouts
      .filter(
        (candidate) =>
          candidate.object.kind === entry.object.kind &&
          candidate.object.name === entry.object.name &&
          time >= timeOf(candidate) - clockSkewMs &&
          time <= timeOf(candidate) + rolloutScalingMs,
      )
      .sort((left, right) => timeOf(right) - timeOf(left))[0];

    if (!rollout) return true;

    steps.set(rollout.id, [...(steps.get(rollout.id) ?? []), entry]);

    return false;
  });

  return rest.map((entry) => {
    const scaling = steps.get(entry.id);

    if (!scaling) return entry;

    const lines = [...scaling]
      .sort((left, right) => timeOf(left) - timeOf(right))
      .map((step) => `${clock(step)}  ${step.summary.replace(/^ScalingReplicaSet: /, "")}`);

    return {
      ...entry,
      detail: [
        entry.detail,
        ...lines.slice(0, listedSteps),
        lines.length > listedSteps ? `… and ${lines.length - listedSteps} more scaling steps` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  });
};

export interface PrecedingChange {
  readonly entry: TimelineEntry;
  readonly minutesBefore: number;
}

/**
 * The first occurrence of the worst problem in the entries, and the changes that came shortly
 * before it, nearest first:
 * the likeliest causes are what changed just before trouble began.
 */
export const changesBeforeFirstProblem = (entries: readonly TimelineEntry[], maxChanges = 3) => {
  // The worst trouble matters most: a warning that has repeated for days would always come first.
  const problems = entries
    .filter(isProblem)
    .sort((left, right) => severityRank[right.severity] - severityRank[left.severity] || timeOf(left) - timeOf(right));
  const problem = problems[0];

  if (!problem) return undefined;

  const at = timeOf(problem);
  const candidates = entries
    // A pod created by its controller, or a Job by its CronJob's schedule, is a consequence, not a cause.
    .filter(
      (entry) =>
        isChange(entry) &&
        !(entry.kind === "created" && entry.object.kind === "Pod") &&
        !entry.id.startsWith("job:") &&
        timeOf(entry) <= at &&
        entry.id !== problem.id,
    )
    .sort((left, right) => timeOf(right) - timeOf(left));
  // An Event such as ScalingReplicaSet repeats a rollout or scale that another source describes better.
  const echoes = (entry: TimelineEntry) =>
    entry.id.startsWith("event:") &&
    candidates.some(
      (other) =>
        !other.id.startsWith("event:") &&
        other.object.name === entry.object.name &&
        Math.abs(timeOf(other) - timeOf(entry)) <= echoWindowMs,
    );
  const changes: PrecedingChange[] = candidates
    .filter((entry) => !echoes(entry))
    .slice(0, maxChanges)
    .map((entry) => ({ entry, minutesBefore: Math.round((at - timeOf(entry)) / 60_000) }));

  return { problem, changes };
};
