/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { iso, oneLine, parseTime } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineEntryKind, TimelineSeverity, TimelineWindow } from "../timeline-entry";

/** Reasons whose Warning means a workload lost pods or containers, not only that it struggles. */
const criticalReasons = new Set([
  "OOMKilling",
  "SystemOOM",
  "Evicted",
  "NodeNotReady",
  "Rebooted",
  "EvictionThresholdMet",
]);

const scaleReasons = new Set(["ScalingReplicaSet", "SuccessfulRescale"]);

/** Normal events about rollouts and scaling, which the timeline reads beside the warnings. */
export const rolloutEventReasons = ["ScalingReplicaSet", "SuccessfulRescale"] as const;

export const freelensChangeReason = "FreelensChange";

/** The first and last time an Event happened: core/v1 and events.k8s.io/v1 fields alike. */
export const eventTimes = (event: RawObject) => {
  const last = parseTime(
    event.series?.lastObservedTime ?? event.lastTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp,
  );
  const first = parseTime(event.firstTimestamp ?? event.eventTime ?? event.metadata?.creationTimestamp);

  return { first: Number.isFinite(first) ? first : last, last: Number.isFinite(last) ? last : first };
};

export const eventCount = (event: RawObject) => Math.max(1, Number(event.count ?? event.series?.count ?? 1) || 1);

/**
 * A message with what differs from one occurrence to the next taken out: numbers, hashes and the
 * random suffixes of pod names. Events with the same reason and template are one line.
 */
export const messageTemplate = (message: string) =>
  message
    .replace(/\b[0-9a-f]{8,}\b/gi, "*")
    .replace(/-[a-z0-9]{5}\b/g, "-*")
    .replace(/-[a-f0-9]{8,10}(?=-\*|\b)/g, "-*")
    .replace(/\d+(\.\d+)?/g, "#")
    .slice(0, 200);

const involvedOf = (event: RawObject): RawObject => event.involvedObject ?? event.regarding ?? {};

const kindOf = (event: RawObject): TimelineEntryKind => {
  if (event.reason === freelensChangeReason) return "change";
  if (scaleReasons.has(event.reason)) return "scale";

  return "event";
};

const severityOf = (event: RawObject): TimelineSeverity =>
  event.type === "Warning" ? (criticalReasons.has(event.reason) ? "critical" : "warning") : "info";

/** The id of the change record a FreelensChange event is about, so that it merges with the record. */
const changeRecordIdOf = (message: string) => /Freelens change record ([\w.-]+)\)?\s*$/.exec(message)?.[1];

/**
 * The Events that happened in the window, one entry each. An Event that repeated since before the
 * window sits at its last time, and says since when it repeats.
 */
export const eventEntries = (events: readonly RawObject[], window: TimelineWindow): TimelineEntry[] =>
  events.flatMap((event): TimelineEntry[] => {
    const { first, last } = eventTimes(event);

    if (!Number.isFinite(last) || last < window.since || first > window.until) return [];

    const involved = involvedOf(event);
    const message = oneLine(event.message ?? event.note ?? "", 400);
    const count = eventCount(event);
    const before = first < window.since;
    const time = before ? last : first;
    const kind = kindOf(event);
    const recordId = kind === "change" ? changeRecordIdOf(message) : undefined;

    return [
      {
        id: recordId
          ? `change:${recordId}`
          : `event:${event.metadata?.uid ?? `${event.metadata?.namespace}/${event.metadata?.name}`}`,
        time: iso(time),
        kind,
        severity: severityOf(event),
        object: {
          apiVersion: involved.apiVersion ?? "",
          kind: involved.kind ?? "",
          namespace: involved.namespace,
          name: involved.name ?? "",
          uid: involved.uid,
        },
        summary: oneLine(`${event.reason ?? "Event"}: ${message}`),
        detail:
          [
            count > 1 ? `${count} times, first ${iso(first)}, last ${iso(last)}` : "",
            before ? `repeating since before the window (${iso(first)})` : "",
            event.source?.component || event.reportingController
              ? `from ${event.source?.component ?? event.reportingController}${event.source?.host ? ` on ${event.source.host}` : ""}`
              : "",
          ]
            .filter(Boolean)
            .join("\n") || undefined,
        source: "cluster",
        count: count > 1 ? count : undefined,
      },
    ];
  });
