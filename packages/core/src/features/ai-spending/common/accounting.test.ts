/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { attributePlanShare, decideSpend, describeMeter, metersFor, periodEnd, periodStart } from "./accounting";
import { defaultAiSpendingPreferences, readAiSpendingPreferences } from "./preferences";
import { costOf, priceOf } from "./prices";

import type { AiLedgerEntry, AiPlanObservation, AiSpendInputs } from "./accounting";
import type { AiSpendingPreferences } from "./preferences";
import type { AiSourceId, AiSourceKind } from "./sources";

const now = Date.UTC(2026, 11, 15, 12);
const hour = 3_600_000;

const entry = (changes: Partial<AiLedgerEntry>): AiLedgerEntry => ({
  time: now - hour,
  source: "codex",
  kind: "pay-per-use",
  model: "gpt-6-luna",
  feature: "check-model",
  work: "background",
  tokens: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
  cost: "estimated",
  ...changes,
});

const inputs = ({
  entries = [],
  kinds = {},
  preferences = {},
  plans = {},
}: {
  entries?: AiLedgerEntry[];
  kinds?: Partial<Record<AiSourceId, AiSourceKind>>;
  preferences?: Partial<AiSpendingPreferences>;
  plans?: Partial<Record<AiSourceId, AiPlanObservation[]>>;
}): AiSpendInputs => ({
  now,
  preferences: { ...defaultAiSpendingPreferences, ...preferences },
  entries,
  plans,
  kindOf: (source) => kinds[source] ?? "pay-per-use",
  reportsCost: (source) => source === "claude",
});

describe("the billing month", () => {
  it("starts on the reset day, in this month or the last", () => {
    expect(new Date(periodStart(now, 1)).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(new Date(periodStart(now, 20)).toISOString()).toBe("2026-11-20T00:00:00.000Z");
    expect(new Date(periodEnd(now, 20)).toISOString()).toBe("2026-12-20T00:00:00.000Z");
    expect(new Date(periodStart(Date.UTC(2027, 0, 3), 5)).toISOString()).toBe("2026-12-05T00:00:00.000Z");
  });
});

describe("pay per use", () => {
  it("sums the money of every pay-per-use source this month, apart for background work and chats", () => {
    const meters = metersFor(
      inputs({
        entries: [
          entry({ costUsd: 3 }),
          entry({ source: "claude", costUsd: 2, cost: "reported" }),
          entry({ costUsd: 5, work: "chat", feature: "chat" }),
          entry({ costUsd: 100, time: Date.UTC(2026, 10, 30) }),
          entry({ costUsd: 50, kind: "subscription" }),
        ],
      }),
      "codex",
      "background",
      "gpt-6-luna",
    );

    expect(meters).toEqual([
      expect.objectContaining({ id: "pay-per-use:background", unit: "usd", used: 5, limit: 10, period: "this month" }),
    ]);
  });

  it("stops background work at its limit, and skips a run whose estimate would go past it", () => {
    const spent = inputs({ entries: [entry({ costUsd: 9.99 })] });

    expect(decideSpend(spent, { source: "codex", model: "gpt-6-luna", work: "background" }).allowed).toBe(true);

    // gpt-6-luna: $0.10 per million input tokens, so 200 million tokens is $20.
    const big = decideSpend(spent, {
      source: "codex",
      model: "gpt-6-luna",
      work: "background",
      estimate: { input: 200_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
    });

    expect(big.allowed).toBe(false);
    expect(big.reason).toMatch(/would go past the limit for background work/);

    const over = decideSpend(inputs({ entries: [entry({ costUsd: 10 })] }), {
      source: "codex",
      model: "gpt-6-luna",
      work: "background",
    });

    expect(over).toMatchObject({ allowed: false, level: "over" });
    expect(over.reason).toMatch(/limit for background work is reached: \$10\.00 of \$10\.00/);
  });

  it("lets chats run without a limit by default, and warns at 80% and stops at 100% of one", () => {
    const chats = (used: number) =>
      decideSpend(
        inputs({
          entries: [entry({ costUsd: used, work: "chat", feature: "chat" })],
          preferences: { payPerUse: { background: 10, chats: 5, overall: null } },
        }),
        { source: "codex", model: "gpt-6-luna", work: "chat" },
      );

    expect(
      decideSpend(inputs({ entries: [entry({ costUsd: 500, work: "chat" })] }), {
        source: "codex",
        model: "gpt-6-luna",
        work: "chat",
      }),
    ).toMatchObject({ allowed: true, level: "ok" });
    expect(chats(1)).toMatchObject({ allowed: true, level: "ok" });
    expect(chats(4)).toMatchObject({ allowed: true, level: "warn" });
    expect(chats(5)).toMatchObject({ allowed: false, level: "over" });
    expect(
      decideSpend(
        inputs({
          entries: [entry({ costUsd: 5, work: "chat" })],
          preferences: { payPerUse: { background: 10, chats: 5, overall: null } },
        }),
        { source: "codex", model: "gpt-6-luna", work: "chat", allowedPastLimit: true },
      ),
    ).toMatchObject({ allowed: true, level: "over" });
  });

  it("applies the overall limit to chats and background work together", () => {
    const decision = decideSpend(
      inputs({
        entries: [entry({ costUsd: 2 }), entry({ costUsd: 6, work: "chat" })],
        preferences: { payPerUse: { background: 10, chats: null, overall: 8 } },
      }),
      { source: "codex", model: "gpt-6-luna", work: "background" },
    );

    expect(decision.allowed).toBe(false);
    expect(decision.meters.map((meter) => meter.id)).toContain("pay-per-use:overall");
  });

  it("refuses background work on a model without a price until the user sets one or a token cap", () => {
    const unpriced = decideSpend(inputs({}), { source: "codex", model: "unknown-model", work: "background" });

    expect(unpriced.allowed).toBe(false);
    expect(unpriced.reason).toMatch(/No price is known for unknown-model/);

    const priced = decideSpend(inputs({ preferences: { prices: { "unknown-model": { input: 1, output: 2 } } } }), {
      source: "codex",
      model: "unknown-model",
      work: "background",
    });

    expect(priced.allowed).toBe(true);

    const capped = inputs({
      preferences: { sources: { codex: { tokenCap: 5000 } } },
      entries: [entry({ model: "unknown-model", tokens: { input: 4000, output: 1000, cacheRead: 0, cacheWrite: 0 } })],
    });

    expect(decideSpend(capped, { source: "codex", model: "unknown-model", work: "background" })).toMatchObject({
      allowed: false,
    });
  });

  it("refuses background work with no model on a source that does not report its cost, until a token cap is set", () => {
    for (const source of ["codex", "openai"] as const) {
      const refused = decideSpend(inputs({}), { source, model: "", work: "background" });

      expect(refused.allowed).toBe(false);
      expect(refused.reason).toMatch(/No model is chosen for background work on/);
    }

    const capped = inputs({ preferences: { sources: { codex: { tokenCap: 50_000 } } } });

    expect(decideSpend(capped, { source: "codex", model: "", work: "background" }).allowed).toBe(true);
  });

  it("admits Claude Code's default model on a conservative estimate", () => {
    const estimate = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
    const roomFor = (limit: number) =>
      decideSpend(
        inputs({ preferences: { payPerUse: { ...defaultAiSpendingPreferences.payPerUse, background: limit } } }),
        {
          source: "claude",
          model: "",
          work: "background",
          estimate,
        },
      );

    // A million input tokens at the highest built-in Claude price is $8; priced at $0 it always fit.
    expect(roomFor(5).allowed).toBe(false);
    expect(roomFor(20).allowed).toBe(true);
  });

  it("adds no 'no price' meter to the overview, which names no model", () => {
    const meters = metersFor(inputs({}), "codex", "background");

    expect(meters.map((meter) => meter.id)).toEqual(["pay-per-use:background"]);
  });

  it("knows Claude Code's cost from its reports, so it needs no price", () => {
    expect(decideSpend(inputs({}), { source: "claude", model: "haiku", work: "background" }).allowed).toBe(true);
  });
});

describe("subscription", () => {
  const plans = {
    claude: [
      { window: "five_hour", utilization: 0.4, resetsAt: now + 2 * hour, at: now - 60_000 },
      { window: "seven_day", utilization: 0.1, resetsAt: now + 48 * hour, at: now - 60_000 },
    ],
  };

  it("limits background work to its share of each window the plan reports", () => {
    const shared = (share: number) =>
      inputs({
        kinds: { claude: "subscription" },
        plans,
        entries: [
          entry({
            source: "claude",
            kind: "subscription",
            planShare: [
              { window: "five_hour", share, resetsAt: now + 2 * hour },
              { window: "seven_day", share: share / 5, resetsAt: now + 48 * hour },
            ],
          }),
          // An earlier five-hour window: it does not count any more.
          entry({
            source: "claude",
            kind: "subscription",
            time: now - 6 * hour,
            planShare: [{ window: "five_hour", share: 0.5, resetsAt: now - 3 * hour }],
          }),
        ],
      });

    const meters = metersFor(shared(0.05), "claude", "background");

    expect(meters.map((meter) => [meter.period, meter.unit, Math.round(meter.used), meter.limit])).toEqual([
      ["five_hour", "percent", 5, 20],
      ["seven_day", "percent", 1, 20],
    ]);
    expect(decideSpend(shared(0.05), { source: "claude", model: "haiku", work: "background" }).allowed).toBe(true);
    expect(decideSpend(shared(0.2), { source: "claude", model: "haiku", work: "background" })).toMatchObject({
      allowed: false,
      level: "over",
    });
  });

  it("caps background work in tokens per five hours when the plan does not report its usage", () => {
    const meters = metersFor(
      inputs({
        kinds: { muse: "subscription" },
        entries: [
          entry({
            source: "muse",
            kind: "subscription",
            tokens: { input: 600_000, output: 0, cacheRead: 9e9, cacheWrite: 0 },
          }),
        ],
      }),
      "muse",
      "background",
    );

    expect(meters).toEqual([
      expect.objectContaining({ unit: "tokens", used: 600_000, limit: 1_000_000, period: "5 hours" }),
    ]);
    expect(metersFor(inputs({ kinds: { muse: "subscription" } }), "muse", "chat")).toEqual([]);
  });

  it("estimates a run's share from the share per token earlier runs used", () => {
    const history = inputs({
      kinds: { claude: "subscription" },
      plans: { claude: [{ window: "five_hour", utilization: 0.5, resetsAt: now + hour, at: now }] },
      entries: [
        entry({
          source: "claude",
          kind: "subscription",
          tokens: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 },
          planShare: [{ window: "five_hour", share: 0.1, resetsAt: now + hour }],
        }),
      ],
    });

    // 10% so far, and 100,000 tokens used 10%: 150,000 more would make 25%, past 20%.
    expect(
      decideSpend(history, {
        source: "claude",
        model: "haiku",
        work: "background",
        estimate: { input: 150_000, output: 0, cacheRead: 0, cacheWrite: 0 },
      }).allowed,
    ).toBe(false);
    expect(
      decideSpend(history, {
        source: "claude",
        model: "haiku",
        work: "background",
        estimate: { input: 50_000, output: 0, cacheRead: 0, cacheWrite: 0 },
      }).allowed,
    ).toBe(true);
  });
});

describe("attributePlanShare", () => {
  const after = { window: "five_hour", utilization: 0.31, resetsAt: now + hour };

  it("takes the rise of the window's usage over the run when it was seen just before", () => {
    expect(attributePlanShare({ ...after, utilization: 0.28, at: now - 60_000 }, after, now, 5000, undefined)).toBe(
      0.03,
    );
  });

  it("estimates from the learned rate when the last observation is old or of another window", () => {
    expect(attributePlanShare({ ...after, utilization: 0.1, at: now - 2 * hour }, after, now, 5000, 1e-6)).toBeCloseTo(
      0.005,
    );
    expect(
      attributePlanShare(
        { ...after, utilization: 0.1, resetsAt: now - hour, at: now - 60_000 },
        after,
        now,
        5000,
        undefined,
      ),
    ).toBe(0);
  });
});

describe("local", () => {
  it("is unlimited by default, and capped per hour when the user sets a cap", () => {
    const local = (limit: number | null) =>
      decideSpend(
        inputs({
          kinds: { openai: "local" },
          preferences: { local: { background: limit, chats: null } },
          entries: [
            entry({
              source: "openai",
              kind: "local",
              time: now - hour / 2,
              tokens: { input: 90_000, output: 10_000, cacheRead: 0, cacheWrite: 0 },
            }),
            entry({
              source: "openai",
              kind: "local",
              time: now - 2 * hour,
              tokens: { input: 1e9, output: 0, cacheRead: 0, cacheWrite: 0 },
            }),
          ],
        }),
        { source: "openai", model: "qwen", work: "background" },
      );

    expect(local(null)).toMatchObject({ allowed: true });
    expect(local(100_000)).toMatchObject({ allowed: false });
    expect(local(200_000)).toMatchObject({ allowed: true });
  });
});

describe("the settings and the prices", () => {
  it("reads stored settings, keeping no limit apart from a missing one", () => {
    expect(readAiSpendingPreferences(undefined)).toEqual(defaultAiSpendingPreferences);
    expect(
      readAiSpendingPreferences({
        resetDay: 40,
        payPerUse: { background: null, chats: 3 },
        subscription: { background: 250 },
        sources: { claude: { kind: "local" }, nope: { kind: "local" }, codex: { kind: "bogus", tokenCap: 1000 } },
        prices: { "my-model": { input: 1, output: 2 }, bad: { input: "x" } },
      }),
    ).toEqual({
      resetDay: 1,
      payPerUse: { background: null, chats: 3, overall: null },
      subscription: { background: 100, chats: null },
      local: { background: null, chats: null },
      sources: { claude: { kind: "local" }, codex: { tokenCap: 1000 } },
      prices: { "my-model": { input: 1, output: 2 } },
    });
  });

  it("finds a price by the model's name without its provider or case, the user's first", () => {
    expect(priceOf("openai/GPT-6-Luna")).toEqual({ input: 0.1, output: 0.5, cacheRead: 0.01 });
    expect(priceOf("gpt-6-luna", { "GPT-6-LUNA": { input: 9, output: 9 } })).toEqual({ input: 9, output: 9 });
    expect(priceOf("something-else")).toBeUndefined();
    expect(
      costOf({ input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0 }, { input: 1, output: 2 }),
    ).toBe(4);
  });

  it("describes a meter for a person", () => {
    expect(
      describeMeter({ id: "x", kind: "pay-per-use", unit: "usd", used: 3.2, limit: 10, period: "this month" }),
    ).toBe("$3.20 of $10.00 (this month)");
    expect(
      describeMeter({ id: "x", kind: "subscription", unit: "percent", used: 12, limit: null, period: "five_hour" }),
    ).toBe("12% of the plan (five-hour, no limit)");
  });
});
