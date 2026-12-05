/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { memorySpendMeter } from "./test-utils/memory-spend-meter";

import type { AiRunInfo } from "./spend-meter";

const chatRun: AiRunInfo = { source: "claude", model: "haiku", work: "chat", feature: "chat", clusterName: "kwok" };
const backgroundRun: AiRunInfo = { ...chatRun, work: "background", feature: "check-model" };
const tokens = (input: number, output = 0) => ({ input, output, cacheRead: 0, cacheWrite: 0 });

describe("AiSpendMeter", () => {
  it("records a run once, with the cost the tool reported and the final usage over the per-message one", async () => {
    const test = memorySpendMeter();

    await test.meter.ready();

    const run = test.meter.start(chatRun);

    run.usage(tokens(100, 5), { messageId: "m1" });
    run.usage(tokens(100, 5), { messageId: "m1" });
    run.usage(tokens(50, 5), { messageId: "m2" });
    expect(run.tokens).toEqual(tokens(150, 10));

    run.usage(tokens(160, 12), { final: true, costUsd: 0.002 });
    run.finish();
    run.finish();

    expect(test.ledger).toEqual([
      expect.objectContaining({
        source: "claude",
        kind: "subscription",
        work: "chat",
        tokens: tokens(160, 12),
        costUsd: 0.002,
        cost: "reported",
        clusterName: "kwok",
      }),
    ]);
  });

  it("estimates the cost from the price list when the tool does not report it", async () => {
    const test = memorySpendMeter({ detected: { codex: { kind: "pay-per-use", detail: "key" } } });
    const run = test.meter.start({ ...backgroundRun, source: "codex", model: "gpt-6-luna" });

    run.usage(tokens(1_000_000, 1_000_000), { final: true });

    expect(run.finish()).toMatchObject({ costUsd: 0.6, cost: "estimated", kind: "pay-per-use" });
  });

  it("measures a subscription run's share of each window from the plan's usage before and after it", async () => {
    const test = memorySpendMeter();
    const resetsAt = test.now + 3_600_000;

    test.meter.observePlan("claude", [{ window: "five_hour", utilization: 0.1, resetsAt }]);
    test.now += 60_000;

    const run = test.meter.start(backgroundRun);

    run.usage(tokens(10_000), { final: true });
    run.plan([{ window: "five_hour", utilization: 0.13, resetsAt }]);

    const entry = run.finish();

    expect(entry?.planShare?.[0]).toMatchObject({ window: "five_hour" });
    expect(entry?.planShare?.[0].share).toBeCloseTo(0.03);
  });

  it("stops a background run that goes past its limit while it runs", async () => {
    const test = memorySpendMeter({ detected: { codex: { kind: "pay-per-use", detail: "key" } } });
    const run = test.meter.start({ ...backgroundRun, source: "codex", model: "gpt-6-astra" });

    expect(run.check().allowed).toBe(true);

    // gpt-6-astra: $10 per million input tokens.
    run.usage(tokens(1_100_000));

    expect(run.check()).toMatchObject({ allowed: false, level: "over" });
  });

  it("tells the user once per threshold of a limit, and logs what the limiter does", async () => {
    const test = memorySpendMeter({
      detected: { codex: { kind: "pay-per-use", detail: "key" } },
      preferences: { payPerUse: { background: 1, chats: null, overall: null } },
    });
    const spend = (usd: number) => {
      const run = test.meter.start({ ...backgroundRun, source: "codex", model: "gpt-6-luna" });

      run.usage(tokens(0), { final: true, costUsd: usd });
      run.finish();
    };

    spend(0.3);
    expect(test.notices).toEqual([]);
    spend(0.3);
    expect(test.notices.map((notice) => notice.text)).toEqual([
      "AI spending: Pay per use background work at 50% of the limit, $0.60 of $1.00 (this month).",
    ]);
    spend(0.1);
    expect(test.notices).toHaveLength(1);
    spend(0.5);
    expect(test.notices.at(-1)).toEqual({
      text: "AI spending: Pay per use background work reached the limit, $1.20 of $1.00 (this month). Background AI work is paused.",
      level: "error",
    });

    test.meter.logEvent(backgroundRun, "skipped", "over the limit");
    test.meter.allowPastLimit(chatRun, "chats are over");
    expect(test.ledger.slice(-2)).toEqual([
      expect.objectContaining({ event: "skipped", note: "over the limit", tokens: tokens(0) }),
      expect.objectContaining({ event: "allowed", note: "chats are over", work: "chat" }),
    ]);
  });

  it("an identical skipped event is written once an hour", async () => {
    const test = memorySpendMeter();

    await test.meter.ready();
    test.meter.logEvent(backgroundRun, "skipped", "over the limit");
    test.meter.logEvent(backgroundRun, "skipped", "over the limit");
    test.meter.logEvent({ ...backgroundRun, clusterName: "other" }, "skipped", "over the limit");
    test.meter.logEvent(backgroundRun, "skipped", "over another limit");
    expect(test.ledger).toHaveLength(3);

    test.now += 61 * 60_000;
    test.meter.logEvent(backgroundRun, "skipped", "over another limit");
    expect(test.ledger).toHaveLength(4);
  });

  it("starts from the ledger on disk", async () => {
    const test = memorySpendMeter({
      detected: { codex: { kind: "pay-per-use", detail: "key" } },
      entries: [
        {
          time: Date.UTC(2026, 11, 2),
          source: "codex",
          kind: "pay-per-use",
          model: "gpt-6-luna",
          feature: "check-model",
          work: "background",
          tokens: tokens(1),
          costUsd: 10,
          cost: "reported",
        },
      ],
    });

    await test.meter.ready();

    expect(test.meter.decide({ ...backgroundRun, source: "codex", model: "gpt-6-luna" }).allowed).toBe(false);
  });

  describe("runs that go on at the same time", () => {
    const codex = () => memorySpendMeter({ detected: { codex: { kind: "pay-per-use", detail: "key" } } });
    const astra: AiRunInfo = { ...backgroundRun, source: "codex", model: "gpt-6-astra" };
    // gpt-6-astra costs $10 and $50 per million tokens: this run is expected to cost $3, and the limit is $10.
    const options = { estimate: tokens(200_000, 20_000), timeoutMs: 300_000 };

    it("does not start a second run that would pass the limit with the first one's reservation", async () => {
      const test = codex();

      await test.meter.ready();

      const first = test.meter.admit(astra, options);

      expect(first.run?.reservedUsd).toBe(9);

      const second = test.meter.admit(astra, options);

      expect(second.run).toBeUndefined();
      expect(second.decision).toMatchObject({
        allowed: false,
        reason: expect.stringMatching(/would go past the limit/),
      });
    });

    it("releases what a run held when it finishes or is cancelled", async () => {
      const test = codex();

      await test.meter.ready();

      const first = test.meter.admit(astra, options).run!;

      first.cancel();

      const second = test.meter.admit(astra, options).run!;

      expect(second).toBeDefined();

      second.usage(tokens(50_000), { final: true });
      second.finish();

      // $0.50 was used: it counts as used, and the rest of the reservation is back.
      const third = test.meter.admit(astra, options);

      expect(third.run?.reservedUsd).toBeCloseTo(9);
      expect(test.ledger).toHaveLength(1);
    });

    it("counts a run at what it used when that is more than it reserved", async () => {
      const test = codex();

      await test.meter.ready();

      const first = test.meter.admit(astra, { estimate: tokens(10_000), timeoutMs: 300_000 }).run!;

      first.usage(tokens(900_000), { final: true });

      expect(test.meter.decide(astra).allowed).toBe(true);

      first.usage(tokens(1_100_000), { final: true });

      expect(test.meter.decide(astra).allowed).toBe(false);
    });

    it("checks a running run against what the others have actually used, not what they reserved", async () => {
      const test = codex();

      await test.meter.ready();

      const first = test.meter.admit(astra, { estimate: tokens(20_000), timeoutMs: 300_000 }).run!;
      const second = test.meter.admit(astra, { estimate: tokens(20_000), timeoutMs: 300_000 }).run!;

      expect(second.check().allowed).toBe(true);

      first.usage(tokens(1_100_000), { final: true });

      expect(second.check()).toMatchObject({ allowed: false });
    });

    it("stops counting the reservation of a run that never ended, after twice its timeout", async () => {
      const test = codex();

      await test.meter.ready();
      test.meter.admit(astra, options);

      expect(test.meter.decide(astra, { estimate: options.estimate }).allowed).toBe(false);

      test.now += 2 * options.timeoutMs + 1;

      expect(test.meter.decide(astra, { estimate: options.estimate }).allowed).toBe(true);
    });
  });
});
