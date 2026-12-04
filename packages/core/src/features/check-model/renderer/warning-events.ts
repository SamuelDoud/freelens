/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { KubeAccess, RawObject } from "../../change-records/renderer/kube-access";
import type { WarningEventSummary } from "../common/themes";

const pageSize = 500;
/** The most Warning Events one run reads: on a busy cluster the newest of them say enough. */
export const maxWarningEvents = 5000;

const timeOf = (...values: unknown[]) => {
  for (const value of values) {
    const time = typeof value === "string" ? Date.parse(value) : Number.NaN;

    if (Number.isFinite(time)) return time;
  }

  return undefined;
};

/** An Event as the check model reads it; nothing else of it is kept. */
export const summariseEvent = (event: RawObject, now: number): WarningEventSummary => ({
  reason: String(event.reason ?? "Unknown"),
  message: String(event.message ?? event.note ?? ""),
  namespace: event.metadata?.namespace,
  object: {
    kind: String(event.involvedObject?.kind ?? event.regarding?.kind ?? ""),
    name: String(event.involvedObject?.name ?? event.regarding?.name ?? ""),
  },
  count: Number(event.count ?? event.series?.count ?? 1) || 1,
  lastSeen:
    timeOf(event.lastTimestamp, event.series?.lastObservedTime, event.eventTime, event.metadata?.creationTimestamp) ??
    now,
  firstSeen: timeOf(event.firstTimestamp, event.eventTime),
  node: event.source?.host ?? event.reportingInstance ?? undefined,
});

/**
 * The Warning Events of every namespace the user may list, a page at a time, at most
 * `maxWarningEvents`: only their summaries are kept, so a cluster with many events costs a few
 * requests and no more memory than the summaries.
 */
export async function readWarningEvents(kube: KubeAccess, now: number): Promise<WarningEventSummary[]> {
  const summaries: WarningEventSummary[] = [];
  let next: string | undefined;

  do {
    const page = await kube({
      method: "GET",
      path: "/api/v1/events",
      query: { fieldSelector: "type=Warning", limit: pageSize, ...(next ? { continue: next } : {}) },
    });

    for (const event of (page?.items ?? []) as RawObject[]) {
      summaries.push(summariseEvent(event, now));
    }

    next = page?.metadata?.continue || undefined;
  } while (next && summaries.length < maxWarningEvents);

  return summaries;
}
