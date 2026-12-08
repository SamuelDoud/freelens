/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  crossedThreshold,
  decideBilledCall,
  describeLimit,
  formatUsd,
  monthlyLimitUsd,
  scaledLimitUsd,
} from "./cost-limit";

const scaled = { mode: "scaled" as const, fixedUsd: 5 };
const clusters = (count: number, nodes: number) => Array.from({ length: count }, () => ({ nodes }));

describe("the limit on billed cloud reads", () => {
  it("is the base alone with no cloud cluster", () => {
    expect(scaledLimitUsd([])).toBe(1);
  });

  it.each([
    ["one 20-node cluster", clusters(1, 20), 1.6],
    ["one 1,000-node cluster", clusters(1, 1000), 6.5],
    ["ten 300-node clusters", clusters(10, 300), 21],
    ["forty 500-node clusters, capped", clusters(40, 500), 25],
  ])("scales with the clusters as the plan's examples: %s", (_name, counted, expected) => {
    expect(scaledLimitUsd(counted)).toBe(expected);
  });

  it("never goes down within the month, so it never falls below what was spent", () => {
    expect(monthlyLimitUsd(scaled, clusters(1, 20), 6.5)).toBe(6.5);
    expect(monthlyLimitUsd(scaled, clusters(1, 1000), 1.6)).toBe(6.5);
  });

  it("is the typed amount when fixed, and nothing with no billed reads", () => {
    expect(monthlyLimitUsd({ mode: "fixed", fixedUsd: 3.25 }, clusters(40, 500), 25)).toBe(3.25);
    expect(monthlyLimitUsd({ mode: "none", fixedUsd: 3 }, clusters(1, 20))).toBe(0);
  });

  it("lets a billed call go only while what is spent, reserved and estimated stays within it", () => {
    const base = { mode: "scaled" as const, limitUsd: 1.6, reservedUsd: 0 };

    expect(decideBilledCall({ ...base, spentUsd: 1.5, estimateUsd: 0.1 }).allowed).toBe(true);
    expect(decideBilledCall({ ...base, spentUsd: 1.5, estimateUsd: 0.11 })).toMatchObject({
      allowed: false,
      reason: "limit-reached",
    });
    expect(decideBilledCall({ ...base, spentUsd: 1.5, reservedUsd: 0.1, estimateUsd: 0.01 }).allowed).toBe(false);
  });

  it("refuses every billed call with no billed reads, whatever it costs", () => {
    expect(
      decideBilledCall({ mode: "none", limitUsd: 0, spentUsd: 0, reservedUsd: 0, estimateUsd: 0.00001 }),
    ).toMatchObject({ allowed: false, reason: "no-billed-reads" });
  });

  it("crosses 80% and then 100%", () => {
    expect(crossedThreshold(1.27, 1.6)).toBeUndefined();
    expect(crossedThreshold(1.28, 1.6)).toBe(0.8);
    expect(crossedThreshold(1.6, 1.6)).toBe(1);
    expect(crossedThreshold(1, 0)).toBeUndefined();
  });

  it("says how it is computed and where the month stands", () => {
    expect(
      describeLimit({ limit: scaled, limitUsd: 6.5, spentUsd: 0.84, clusters: [{ nodes: 1000 }, { nodes: 20 }] }),
    ).toBe(
      "Scales with your clusters: $1.00, plus $0.50 per cloud cluster, plus $0.005 per node, at most $25.00. This month: $6.50 (2 clusters, 1,020 nodes); $0.84 used.",
    );
    expect(describeLimit({ limit: { mode: "none", fixedUsd: 5 }, limitUsd: 0, spentUsd: 0, clusters: [] })).toMatch(
      /^No billed reads/,
    );
  });

  it("shows fractions of a cent", () => {
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.00035)).toBe("$0.00035");
    expect(formatUsd(0.0000123)).toBe("$0.000012");
    expect(formatUsd(0.03)).toBe("$0.03");
  });
});
