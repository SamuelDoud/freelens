/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { changesBeforeFirstProblem, condenseEntries } from "./condense";
import { mergeTimelineEntries, readTimelineEntry } from "./timeline-entry";

import type { TimelineEntry } from "./timeline-entry";

const at = (minutes: number) => new Date(Date.parse("2026-12-04T12:00:00Z") + minutes * 60_000).toISOString();

const entry = (overrides: Partial<TimelineEntry> & Pick<TimelineEntry, "id">): TimelineEntry => ({
  time: at(0),
  kind: "event",
  severity: "warning",
  object: { apiVersion: "v1", kind: "Pod", namespace: "shop", name: "payments-c5d8f9b7c-x1y2z" },
  summary: "BackOff: Back-off restarting failed container api",
  source: "cluster",
  ...overrides,
});

describe("mergeTimelineEntries", () => {
  it("keeps each id once, newest first, with the detail and actor of either", () => {
    const merged = mergeTimelineEntries(
      [entry({ id: "a", time: at(-5), source: "server", actor: "sam" }), entry({ id: "b", time: at(-1) })],
      [entry({ id: "a", time: at(-5), detail: "image api: a → b" })],
    );

    expect(merged.map((item) => [item.id, item.source, item.actor, item.detail])).toEqual([
      ["b", "cluster", undefined, undefined],
      ["a", "server", "sam", "image api: a → b"],
    ]);
  });
});

describe("readTimelineEntry", () => {
  it("reads the server's JSON, and drops what is not an entry", () => {
    expect(
      readTimelineEntry({
        id: "x",
        time: at(0),
        kind: "teleport",
        severity: "bad",
        object: { kind: "Pod", name: "p" },
        summary: "s",
        source: "server",
      }),
    ).toEqual({
      id: "x",
      time: at(0),
      kind: "other",
      severity: "info",
      object: { apiVersion: "", kind: "Pod", namespace: undefined, name: "p", uid: undefined },
      summary: "s",
      detail: undefined,
      actor: undefined,
      source: "server",
    });
    expect(readTimelineEntry({ id: "x", time: "yesterday", object: { kind: "Pod", name: "p" }, summary: "s" })).toBe(
      undefined,
    );
    expect(readTimelineEntry("x")).toBe(undefined);
  });
});

describe("condenseEntries", () => {
  it("folds repeats on pods of one workload into one entry at the first, with the total count", () => {
    const condensed = condenseEntries([
      entry({ id: "e1", time: at(-3), count: 4 }),
      entry({
        id: "e2",
        time: at(-9),
        object: { apiVersion: "v1", kind: "Pod", namespace: "shop", name: "payments-c5d8f9b7c-a9b8c" },
      }),
      entry({ id: "e3", time: at(-1), summary: "Unhealthy: Readiness probe failed" }),
      entry({ id: "r1", time: at(-20), kind: "rollout", severity: "info", summary: "Revision 5" }),
    ]);

    expect(condensed.map((item) => [item.time, item.kind, item.summary, item.count])).toEqual([
      [at(-1), "event", "Unhealthy: Readiness probe failed", undefined],
      [at(-9), "event", "BackOff: Back-off restarting failed container api (on 2 Pods)", 5],
      [at(-20), "rollout", "Revision 5", undefined],
    ]);
    expect(condensed[1].detail?.split("\n")).toHaveLength(2);
  });
});

describe("a rollout's scaling", () => {
  it("goes into the rollout's detail instead of a line for each step", () => {
    const deployment = { apiVersion: "apps/v1", kind: "Deployment", namespace: "shop", name: "payments" };
    const condensed = condenseEntries([
      entry({
        id: "rollout:d-1:5",
        time: at(-20),
        kind: "rollout",
        severity: "info",
        object: deployment,
        summary: "Revision 5",
        detail: "image api: a → b",
      }),
      entry({
        id: "event:s1",
        time: at(-20),
        kind: "scale",
        severity: "info",
        object: deployment,
        summary: "ScalingReplicaSet: Scaled up replica set payments-new to 1",
      }),
      entry({
        id: "event:s2",
        time: at(-19),
        kind: "scale",
        severity: "info",
        object: deployment,
        summary: "ScalingReplicaSet: Scaled down replica set payments-old to 0",
      }),
      entry({
        id: "event:s3",
        time: at(-2),
        kind: "scale",
        severity: "info",
        object: deployment,
        summary: "ScalingReplicaSet: Scaled up replica set payments-new to 5",
      }),
    ]);

    expect(condensed.map((item) => item.id)).toEqual(["event:s3", "rollout:d-1:5"]);
    expect(condensed[1].detail).toBe(
      `image api: a → b\n${at(-20).replace(".000Z", "Z")}  Scaled up replica set payments-new to 1\n${at(-19).replace(".000Z", "Z")}  Scaled down replica set payments-old to 0`,
    );
  });
});

describe("changesBeforeFirstProblem", () => {
  it("picks the worst problem's first occurrence, and names the changes just before it, nearest first", () => {
    const result = changesBeforeFirstProblem([
      entry({ id: "oom-2", time: at(-2), kind: "oom", severity: "critical" }),
      entry({ id: "oom-1", time: at(-10), kind: "oom", severity: "critical" }),
      entry({ id: "rollout", time: at(-28), kind: "rollout", severity: "info" }),
      entry({ id: "config", time: at(-40), kind: "config", severity: "info" }),
      entry({ id: "later", time: at(-5), kind: "scale", severity: "info" }),
      entry({ id: "failed-change", time: at(-12), kind: "change", severity: "warning" }),
      entry({ id: "old-warning", time: at(-50), kind: "event", severity: "warning" }),
      entry({ id: "hpa-stuck", time: at(-45), kind: "scale", severity: "warning" }),
      entry({ id: "job:j-1", time: at(-11), kind: "rollout", severity: "info" }),
      entry({ id: "created:p-1", time: at(-11), kind: "created", severity: "info" }),
    ]);

    expect(result?.problem.id).toBe("oom-1");
    expect(result?.changes.map(({ entry: change, minutesBefore }) => [change.id, minutesBefore])).toEqual([
      ["failed-change", 2],
      ["rollout", 18],
      ["config", 30],
    ]);
  });

  it("has nothing to say without a problem", () => {
    expect(changesBeforeFirstProblem([entry({ id: "r", kind: "rollout", severity: "info" })])).toBeUndefined();
  });
});
