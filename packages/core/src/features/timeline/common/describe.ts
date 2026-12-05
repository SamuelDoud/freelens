/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { changesBeforeFirstProblem, condenseEntries } from "./condense";
import { oneLine } from "./sources/objects";
import { changeKinds, describeObject, timeOf } from "./timeline-entry";

import type { TimelineResult } from "./collect";
import type { TimelineEntry } from "./timeline-entry";

/** How many detail lines of an entry the text keeps. */
const detailLines = 4;

const seconds = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, "Z");

const relevance = (entry: TimelineEntry) =>
  (changeKinds.has(entry.kind) ? 4 : 0) + (entry.severity === "critical" ? 3 : entry.severity === "warning" ? 2 : 0);

const line = (entry: TimelineEntry) =>
  [
    seconds(timeOf(entry)),
    entry.kind,
    entry.severity,
    describeObject(entry.object),
    oneLine(entry.summary, 200) + (entry.count && entry.count > 1 ? ` ×${entry.count}` : ""),
    entry.actor ? `[by ${oneLine(entry.actor, 80)}]` : "",
  ]
    .filter(Boolean)
    .join("  ");

const details = (entry: TimelineEntry) =>
  // A rollout's or change's detail says what changed; an Event's repeats its summary.
  changeKinds.has(entry.kind) && entry.detail
    ? entry.detail
        .split("\n")
        .filter((text) => !text.startsWith("@@") && !text.startsWith("---") && !text.startsWith("+++"))
        .slice(0, detailLines)
        .map((text) => `    ${oneLine(text, 160)}`)
    : [];

/**
 * A timeline as plain text for an agent: what was read, the changes just before the first
 * problem, then the most relevant entries in time order, capped.
 */
export const describeTimeline = (result: TimelineResult, maxEntries = 60): string => {
  const entries = condenseEntries(result.entries);
  const minutes = Math.round((result.window.until - result.window.since) / 60_000);
  const read = result.sources.filter((source) => source.note).map((source) => `${source.name} (${source.note})`);
  const failed = result.sources.filter((source) => source.error).map((source) => `${source.name} (${source.error})`);
  const first = changesBeforeFirstProblem(entries);
  const kept = [...entries]
    .sort((left, right) => relevance(right) - relevance(left) || timeOf(right) - timeOf(left))
    .slice(0, maxEntries)
    .sort((left, right) => timeOf(left) - timeOf(right));
  const left = entries.filter((entry) => !kept.includes(entry));
  const leftByKind = new Map<string, number>();

  for (const entry of left) leftByKind.set(entry.kind, (leftByKind.get(entry.kind) ?? 0) + 1);

  return [
    `What changed: ${describeObject(result.target)}, ${seconds(result.window.since)} to ${seconds(result.window.until)} (${minutes} min).`,
    read.length ? `Read: ${read.join("; ")}.` : "",
    failed.length ? `Not available: ${failed.join("; ")}.` : "",
    result.historyReachesBackTo !== undefined
      ? `The Freelens server's answer was cut: only its newest entries${result.historyReachesBackTo ? `, back to ${result.historyReachesBackTo},` : ""} are here, older changes may be missing.`
      : result.historySince
        ? `The Freelens server keeps history since ${result.historySince}.`
        : "Only what the cluster keeps: Events for about an hour by default, a container's last termination, the revisions a workload keeps.",
    first
      ? `First ${first.problem.severity} problem: ${seconds(timeOf(first.problem))} ${describeObject(first.problem.object)}: ${oneLine(first.problem.summary, 200)}. ${
          first.changes.length
            ? `Changes before it, nearest first: ${first.changes
                .map(
                  ({ entry, minutesBefore }) =>
                    `${minutesBefore} min before, ${describeObject(entry.object)}: ${oneLine(entry.summary, 160)}${entry.actor ? ` (by ${oneLine(entry.actor, 60)})` : ""}`,
                )
                .join("; ")}.`
            : "No change found before it in the window."
        }`
      : "No problem in the window.",
    entries.length === 0
      ? "Nothing changed and nothing went wrong in the window."
      : `Entries, oldest first${left.length ? ` (${kept.length} of ${entries.length}, the most relevant)` : ""}:`,
    ...kept.flatMap((entry) => [line(entry), ...details(entry)]),
    left.length
      ? `Left out: ${[...leftByKind].map(([kind, count]) => `${count} ${kind}`).join(", ")}. Ask for a shorter window or one object for more.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
};
