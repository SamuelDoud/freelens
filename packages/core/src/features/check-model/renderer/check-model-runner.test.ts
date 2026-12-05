/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, reaction } from "mobx";
import { describe, expect, it, vi } from "vitest";
import { emptyCheckModelState } from "../common/analysis";
import { defaultAiCheckModelPreferences } from "../common/preferences";
import { CheckModelRunner } from "./check-model-runner";
import { scheduleCheckModel } from "./start-check-model.injectable";

import type { AiBackgroundRunRequest, AiBackgroundRunResult } from "../../ai-spending/common/state";
import type { Finding } from "../../cluster-checks/common/finding";
import type { CheckModelState } from "../common/analysis";
import type { AiCheckModelPreferences } from "../common/preferences";

const finding = (deployment: string, index: number, severity: Finding["severity"] = "critical"): Finding => ({
  checkId: "crash-loop",
  severity,
  kind: "Pod",
  name: `${deployment}-7d9f8b6c5-${index}aaaa`,
  namespace: "t29-ai-a",
  uid: `${deployment}-${index}`,
  selfLink: `/api/v1/namespaces/t29-ai-a/pods/${deployment}-${index}`,
  message: "Container is crash looping",
  owner: { kind: "Deployment", name: deployment },
});

/** Answers as a model would: an analysis of every theme it was asked about, and a digest. */
const answer = (request: AiBackgroundRunRequest): AiBackgroundRunResult => {
  const ids = [...request.prompt.matchAll(/^(T\d+) /gm)].map((match) => match[1]);

  return {
    ok: true,
    text: JSON.stringify({
      digest: { summary: `${ids.length} themes analysed`, regressions: [], improvements: [] },
      themes: ids.map((id) => ({
        id,
        summary: `analysis of ${id}`,
        action: { type: "restart", target: "workload", summary: "Restart it" },
      })),
    }),
    entry: {
      time: 0,
      source: "claude",
      kind: "subscription",
      model: "claude-haiku-5-5",
      feature: "check-model",
      work: "background",
      tokens: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0 },
      cost: "reported",
    },
  };
};

const setup = (
  options: { preferences?: Partial<AiCheckModelPreferences>; findings?: Finding[]; state?: CheckModelState } = {},
) => {
  let now = Date.UTC(2026, 11, 4, 12);
  let findings = options.findings ?? [];
  let saved: CheckModelState = options.state ?? emptyCheckModelState;
  const runModel = vi.fn(async (request: AiBackgroundRunRequest) => answer(request));
  const runner = new CheckModelRunner({
    clusterId: "c1",
    clusterName: () => "kwok",
    preferences: () => ({ ...defaultAiCheckModelPreferences, ...options.preferences }),
    findings: () => findings,
    checksLoaded: () => true,
    titleOf: () => "Crash loop",
    warningEvents: async () => [],
    runModel,
    load: () => saved,
    save: (next) => {
      saved = next;
    },
    now: () => now,
  });

  return {
    runner,
    runModel,
    saved: () => saved,
    setFindings: (next: Finding[]) => {
      findings = next;
    },
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const many = (deployments: number, perDeployment = 3) =>
  Array.from({ length: deployments }, (_, d) =>
    Array.from({ length: perDeployment }, (__, i) => finding(`app${d}`, i)),
  ).flat();

describe("the check model's runs", () => {
  it("analyses the top themes, caches each by signature, and keeps a digest", async () => {
    const test = setup({ findings: many(3) });

    await test.runner.run("schedule");

    const [request] = test.runModel.mock.calls[0];

    expect(request).toMatchObject({ feature: "check-model", clusterId: "c1", provider: "claude", maxToolCalls: 4 });
    expect(request.tools).toEqual(["get_resource", "list_resources", "get_events"]);
    expect(
      Object.values(test.saved().analyses)
        .map((analysis) => analysis.summary)
        .sort(),
    ).toEqual(["analysis of T1", "analysis of T2", "analysis of T3"]);
    expect(test.saved().digests[0]).toMatchObject({
      summary: "3 themes analysed",
      themes: 3,
      findings: 9,
      model: "claude-haiku-5-5",
    });
    expect(test.saved().day).toEqual({ date: "2026-12-04", themes: 3, tokens: 1200 });
    expect(test.runner.status.get()).toMatchObject({ state: "idle", message: "Analysed 3 of 3 themes" });
  });

  it("calls no model when nothing changed materially, and analyses again only the theme that did", async () => {
    const test = setup({ findings: many(3) });

    await test.runner.run("schedule");
    test.advance(3_600_000);
    // One more finding of app0 does not move its count to another bucket (3 → 4 does: 2–3 → 4–7).
    test.setFindings([...many(3, 3), finding("app1", 9), finding("app1", 10)].slice(0, 9));
    await test.runner.run("schedule");

    expect(test.runModel).toHaveBeenCalledTimes(1);
    expect(test.runner.status.get().message).toBe("Nothing changed materially: no model call");

    test.setFindings([...many(3), finding("app1", 7)]);
    await test.runner.run("change");

    expect(test.runModel).toHaveBeenCalledTimes(2);

    const prompt = test.runModel.mock.calls[1][0].prompt;

    expect(prompt.match(/^T\d+ /gm)).toHaveLength(1);
    expect(prompt).toMatch(/^T1 .*workload=Deployment\/app1 count=4/m);
    expect(prompt).toMatch(/known: analysis of/);
  });

  it("analyses at most its themes per run and per day, the most important first", async () => {
    const test = setup({ findings: many(20), preferences: { themesPerRun: 5, themesPerDay: 7 } });

    await test.runner.run("schedule");
    expect(test.runModel.mock.calls[0][0].prompt.match(/^T\d+ /gm)).toHaveLength(5);

    test.advance(3_600_000);
    await test.runner.run("schedule");
    expect(test.runModel.mock.calls[1][0].prompt.match(/^T\d+ /gm)).toHaveLength(2);

    // The day's themes are used: the rest wait for tomorrow, and with nothing else changed no model is called.
    test.advance(3_600_000);
    await test.runner.run("schedule");
    expect(test.runModel).toHaveBeenCalledTimes(2);

    test.advance(24 * 3_600_000);
    await test.runner.run("schedule");
    expect(test.runModel.mock.calls[2][0].prompt.match(/^T\d+ /gm)).toHaveLength(5);
  });

  it("gives fewer themes to fit the tokens a run may use, and skips a run over the day's tokens", async () => {
    const test = setup({ findings: many(20), preferences: { tokensPerRun: 3000, toolCallsPerRun: 0 } });

    await test.runner.run("schedule");

    const { estimate, prompt } = test.runModel.mock.calls[0][0];

    expect(estimate.input + estimate.output).toBeLessThanOrEqual(3000);
    expect(prompt.match(/^T\d+ /gm)?.length).toBeLessThan(8);

    const capped = setup({
      findings: many(2),
      preferences: { tokensPerDay: 3000 },
      state: { ...emptyCheckModelState, day: { date: "2026-12-04", themes: 0, tokens: 2900 } },
    });

    await capped.runner.run("schedule");

    expect(capped.runModel).not.toHaveBeenCalled();
    expect(capped.runner.status.get()).toMatchObject({
      state: "skipped",
      message: "Skipped: today's 3000 tokens are used",
    });
  });

  it("reports a run the spend limiter did not let start", async () => {
    const test = setup({ findings: many(1) });

    test.runModel.mockResolvedValueOnce({
      ok: false,
      reason: "budget",
      message: "The limit for background work is reached",
    });
    await test.runner.run("schedule");

    expect(test.runner.status.get()).toMatchObject({
      state: "skipped",
      message: "Skipped by the spending limit: The limit for background work is reached",
    });
    expect(test.saved().analyses).toEqual({});
  });
});

describe("the check model's caps and failures", () => {
  const entryOf = (tokens: number) => ({
    time: 0,
    source: "claude" as const,
    kind: "pay-per-use" as const,
    model: "claude-haiku-5-5",
    feature: "check-model" as const,
    work: "background" as const,
    tokens: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 },
    cost: "reported" as const,
  });

  it("asks the run to stop at what the run and the day still allow", async () => {
    const test = setup({
      findings: many(1),
      preferences: { tokensPerRun: 20_000, tokensPerDay: 50_000 },
      state: { ...emptyCheckModelState, day: { date: "2026-12-04", themes: 0, tokens: 40_000 } },
    });

    await test.runner.run("schedule");

    expect(test.runModel.mock.calls[0][0].maxTokens).toBe(10_000);
  });

  it("adds the tokens of a failed run that used some to the day", async () => {
    const test = setup({ findings: many(1) });

    test.runModel.mockResolvedValueOnce({ ok: false, reason: "error", message: "boom", entry: entryOf(30_000) });
    await test.runner.run("schedule");

    expect(test.saved().day.tokens).toBe(30_000);
    expect(test.runner.status.get()).toMatchObject({ state: "error", message: "boom" });
  });

  it("counts the themes it asked about, not the ones the model answered", async () => {
    const test = setup({ findings: many(3) });

    test.runModel.mockImplementationOnce(async (request) => {
      const full = answer(request);

      if (!full.ok) return full;

      const parsed = JSON.parse(full.text);

      return { ...full, text: JSON.stringify({ ...parsed, themes: parsed.themes.slice(0, 1) }) };
    });
    await test.runner.run("schedule");

    expect(test.saved().day.themes).toBe(3);
  });

  it("waits twice, four and eight times the interval after bad answers, and Run now still runs", async () => {
    const test = setup({ findings: many(2) });
    const intervalMs = defaultAiCheckModelPreferences.intervalMinutes * 60_000;
    const badAnswer = async () => ({ ok: true as const, text: "no json here", entry: entryOf(1000) });

    test.runModel.mockImplementation(badAnswer);

    for (const factor of [2, 4, 8]) {
      const before = test.now();

      await test.runner.run("schedule");

      expect(test.runner.status.get().nextRunAt).toBe(before + intervalMs * factor);
      test.advance(intervalMs * factor);
    }

    expect(test.runModel).toHaveBeenCalledTimes(3);

    await test.runner.run("manual");

    expect(test.runModel).toHaveBeenCalledTimes(4);

    test.runModel.mockImplementation(async (request) => answer(request));
    test.advance(intervalMs * 16);
    await test.runner.run("schedule");

    expect(test.runner.status.get().nextRunAt).toBe(test.now() + intervalMs);
  });
});

describe("whether the check model is running", () => {
  it("is observable, so that a view of it follows the run to its end", async () => {
    const test = setup({ findings: many(2) });
    const seen: boolean[] = [];
    const stop = reaction(
      () => test.runner.isRunning,
      (running) => seen.push(running),
    );

    await test.runner.run("manual");
    stop();

    expect(seen).toEqual([true, false]);
    expect(test.runner.isRunning).toBe(false);
  });
});

describe("the check model's schedule", () => {
  it("holds the checks while on, runs when due, sooner when the findings change materially, and lets go when off", async () => {
    vi.useFakeTimers();

    try {
      let now = Date.UTC(2026, 11, 4, 12);
      const findings = observable.box<Finding[]>(many(2));
      const test = setup({ findings: findings.get() });
      const release = vi.fn();
      const checks = {
        run: vi.fn(() => release),
        findings: { get: () => findings.get() } as never,
        isLoaded: { get: () => true } as never,
      };
      const run = vi.spyOn(test.runner, "run");
      const stop = scheduleCheckModel(
        test.runner,
        checks,
        () => 3_600_000,
        () => now,
      );

      expect(checks.run).toHaveBeenCalledWith("background");
      expect(test.runner.status.get().state).toBe("waiting");

      now += 30_000;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(run).toHaveBeenCalledWith("schedule");

      stop();
      expect(release).toHaveBeenCalled();
      expect(test.runner.status.get().state).toBe("off");
    } finally {
      vi.useRealTimers();
    }
  });
});
