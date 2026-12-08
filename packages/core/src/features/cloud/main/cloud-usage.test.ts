/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { defaultCloudPreferences } from "../common/preferences";
import { memoryUsage } from "./test-utils/cloud-test-kit";

import type { CloudPreferences } from "../common/preferences";
import type { CloudCallRecord } from "../common/state";

const fixed = (fixedUsd: number): CloudPreferences => ({
  ...defaultCloudPreferences,
  limit: { mode: "fixed", fixedUsd },
});

const call = (time: number, costUsd: number, operation = "cloudwatch:GetMetricData"): CloudCallRecord => ({
  time,
  cloud: "aws",
  operation,
  purpose: "history",
  billed: costUsd > 0,
  costUsd,
  result: "ok",
  durationMs: 10,
});

const spend = (
  usage: ReturnType<typeof memoryUsage>["usage"],
  usd: number,
  time: number,
  cluster = { id: "c1", name: "prod" },
) => {
  const { reservation } = usage.reserve(usd, cluster);

  reservation?.settle(usd);
  usage.record(call(time, usd));

  return reservation;
};

describe("the cost guard's month", () => {
  it("tells the user once at 80% and once at 100%, and refuses past the limit", async () => {
    const clock = { now: Date.UTC(2026, 11, 6) };
    const { usage, notices } = memoryUsage({ preferences: () => fixed(1), now: () => clock.now });

    await usage.ready();
    spend(usage, 0.5, clock.now);
    spend(usage, 0.31, clock.now);
    spend(usage, 0.01, clock.now);
    expect(notices).toEqual([
      { text: "Cloud reads: 80% of the monthly limit is used, $0.81 of $1.00.", level: "info" },
    ]);

    // Past the limit, a call is refused before it is made.
    expect(usage.reserve(0.19).decision.allowed).toBe(false);

    spend(usage, 0.18, clock.now);
    expect(notices[1]).toEqual({
      text: "Cloud reads: the monthly limit is reached, $1.00 of $1.00. Billed cloud reads stop until next month or a higher limit in Preferences → Cloud; free calls go on.",
      level: "error",
    });
    expect(usage.reserve(0.00001).decision).toMatchObject({ allowed: false, reason: "limit-reached" });
    expect(notices).toHaveLength(2);
  });

  it("holds back what calls in flight reserved, so that two together never go past the limit", () => {
    const { usage } = memoryUsage({ preferences: () => fixed(1) });
    const first = usage.reserve(0.6);

    expect(first.decision.allowed).toBe(true);
    expect(usage.reserve(0.6).decision.allowed).toBe(false);

    first.reservation?.settle(0);
    expect(usage.reserve(0.6).decision.allowed).toBe(true);
  });

  it("counts clusters with a billed read, at their most nodes this month, and never lowers the scaled limit", () => {
    const nodes: Record<string, number> = { c1: 1000 };
    const { usage } = memoryUsage({ nodes, preferences: () => defaultCloudPreferences });

    expect(usage.limitUsd()).toBe(1);
    spend(usage, 0.001, Date.now());
    expect(usage.limitUsd()).toBe(6.5);

    nodes.c1 = 20;
    spend(usage, 0.001, Date.now());
    expect(usage.state()).toMatchObject({ limitUsd: 6.5, countedClusters: 1, countedNodes: 1000 });
  });

  it("keeps the inventory of every call, made or refused, free or billed, and writes it", async () => {
    const clock = { now: Date.UTC(2026, 11, 6) };
    const { usage, months } = memoryUsage({ now: () => clock.now });

    await usage.ready();
    usage.record(call(clock.now, 0, "eks:DescribeCluster"));
    usage.record(call(clock.now + 1, 0.0003));
    usage.record({ ...call(clock.now + 2, 0), result: "refused", detail: "off" });
    await usage.save();

    expect(usage.state().inventory.map(({ operation, count }) => [operation, count])).toEqual([
      ["cloudwatch:GetMetricData", 1],
      ["eks:DescribeCluster", 1],
    ]);
    expect(usage.state().recent.map(({ result }) => result)).toEqual(["refused", "ok", "ok"]);
    expect(months.get("2026-12")?.operations["eks:DescribeCluster"]).toMatchObject({ count: 1 });
  });

  it("starts each month afresh, and reads back what was written of the month", async () => {
    const clock = { now: Date.UTC(2026, 11, 20) };
    const first = memoryUsage({ preferences: () => fixed(1), now: () => clock.now });

    await first.usage.ready();
    spend(first.usage, 0.4, clock.now);
    await first.usage.save();

    const again = memoryUsage({ preferences: () => fixed(1), now: () => clock.now, months: first.months });

    await again.usage.ready();
    expect(again.usage.state().spentUsd).toBeCloseTo(0.4, 10);

    clock.now = Date.UTC(2027, 0, 2);
    expect(again.usage.state()).toMatchObject({ month: "2027-01", spentUsd: 0, inventory: [] });
  });
});
