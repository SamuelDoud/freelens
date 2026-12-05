/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySpendMeter } from "../../ai-spending/main/test-utils/memory-spend-meter";
import { defaultAiChatPreferences } from "../common/preferences";
import { AiChatHost } from "./chat-host";

import type { AiLedgerEntry } from "../../ai-spending/common/accounting";
import type { MemorySpendMeter } from "../../ai-spending/main/test-utils/memory-spend-meter";
import type { AiChatSnapshot } from "../common/chat-state";
import type { AiChatHostDependencies } from "./chat-host";
import type { AiCliTurns, CliTurn } from "./cli-turns";
import type { AiMuseSessions } from "./muse-acp";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const spentOnChats = (usd: number, time: number): AiLedgerEntry => ({
  time,
  source: "claude",
  kind: "pay-per-use",
  model: "haiku",
  feature: "chat",
  work: "chat",
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  costUsd: usd,
  cost: "reported",
});

describe("AiChatHost and the spend limiter", () => {
  let spending: MemorySpendMeter;
  let dependencies: AiChatHostDependencies;
  let host: AiChatHost;
  let views: Map<string, AiChatSnapshot>;
  let cliTurns: { start: ReturnType<typeof vi.fn> };

  const setup = (options: Parameters<typeof memorySpendMeter>[0]) => {
    spending = memorySpendMeter({ detected: { claude: { kind: "pay-per-use", detail: "key" } }, ...options });
    dependencies = { ...dependencies, spending: spending.meter };
    host = new AiChatHost(dependencies);
  };
  const turn = (index = 0) => cliTurns.start.mock.calls[index] as [CliTurn, (event: unknown) => void];
  const signalOf = (index = 0) => cliTurns.start.mock.calls[index][2] as AbortSignal;
  const items = (chatId: string) => views.get(chatId)?.items ?? [];

  beforeEach(() => {
    views = new Map();
    cliTurns = { start: vi.fn() };
    dependencies = {
      preferences: () => defaultAiChatPreferences,
      updatePreferences: () => {},
      resolveCommand: async (provider) => `/usr/local/bin/${provider}`,
      cliTurns: cliTurns as unknown as AiCliTurns,
      muse: { prompt: vi.fn(), stop: vi.fn(), close: vi.fn() } as unknown as AiMuseSessions,
      mcpUrlFor: async (chatId) => `http://127.0.0.1:1/mcp/${chatId}`,
      mcpToken: () => "token",
      hasClusterFrame: () => true,
      sendState: (message) => {
        if (message.kind === "snapshot") views.set(message.snapshot.id, message.snapshot);
        else
          views.set(message.delta.chatId, {
            ...views.get(message.delta.chatId)!,
            ...{ items: host.get(message.delta.chatId)?.items ?? [] },
          });
      },
      sendClosed: vi.fn(),
      sendToolCall: vi.fn(),
      postOpenAi: vi.fn(),
      openWindow: vi.fn(),
      closeWindow: vi.fn(),
      logInfo: () => {},
      sendRunning: vi.fn(),
      spending: undefined as never,
      musePlanUsage: async () => [],
    };
  });

  it("holds a chat's message at its limit, and sends it when the user lets the chat go on, logging that", async () => {
    setup({
      preferences: { payPerUse: { background: 10, chats: 1, overall: null } },
      entries: [spentOnChats(1, Date.UTC(2026, 11, 3))],
    });

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "send", chatId: id, text: "Why is it failing?" });

    const limit = items(id).find((item) => item.kind === "spend-limit");

    expect(limit).toMatchObject({ state: "pending", text: expect.stringMatching(/limit for chats is reached/) });
    expect(cliTurns.start).not.toHaveBeenCalled();
    expect(host.get(id)?.running).toBe(false);

    await host.command({ type: "allow-spending", chatId: id, itemId: limit!.id });
    await flush();

    expect(turn()[0].prompt).toBe("Why is it failing?");
    expect(items(id).find((item) => item.kind === "spend-limit")).toMatchObject({ state: "allowed" });
    expect(spending.ledger.map((entry) => entry.event)).toEqual(["skipped", "allowed"]);
  });

  it("warns a chat once at 80% of its limit", async () => {
    setup({
      preferences: { payPerUse: { background: 10, chats: 1, overall: null } },
      entries: [spentOnChats(0.85, Date.UTC(2026, 11, 3))],
    });

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "send", chatId: id, text: "one" });
    turn()[1]({ kind: "done" });
    await flush();
    await host.command({ type: "send", chatId: id, text: "two" });

    expect(
      items(id)
        .filter((item) => item.kind === "notice")
        .map((item) => item.kind === "notice" && item.text),
    ).toEqual(["AI spending: Chats have used $0.85 of $1.00 (this month)"]);
  });

  it("stops a turn that goes past the limit before its next model call, and logs it in the ledger", async () => {
    setup({ preferences: { payPerUse: { background: 10, chats: 0.01, overall: null } } });

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "send", chatId: id, text: "Look at everything" });

    const [, onEvent] = turn();

    onEvent({
      kind: "usage",
      usage: { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 },
      final: false,
      messageId: "m1",
    });
    expect(signalOf().aborted).toBe(false);

    onEvent({
      kind: "usage",
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
      final: true,
      costUsd: 0.02,
    });
    expect(signalOf().aborted).toBe(true);

    onEvent({ kind: "done", error: "Stopped." });
    await flush();

    expect(items(id).at(-1)).toMatchObject({ kind: "spend-limit", state: "pending" });
    expect(spending.ledger.at(-1)).toMatchObject({ event: "stopped", costUsd: 0.02, cost: "reported", work: "chat" });
  });

  it("lets a change being applied finish before it stops the turn", async () => {
    setup({ preferences: { payPerUse: { background: 10, chats: 0.01, overall: null } } });

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
    await host.command({ type: "send", chatId: id, text: "Scale it" });

    let finishChange!: () => void;

    vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId }) => {
      finishChange = () => host.resolveToolResult(callId, { ok: true, text: "Scaled" });
    });

    const change = host.callTool(id, "scale_workload", {
      kind: "Deployment",
      name: "web",
      namespace: "a",
      replicas: 2,
    });

    turn()[1]({ kind: "usage", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, final: true, costUsd: 1 });
    expect(signalOf().aborted).toBe(false);

    finishChange();

    expect(await change).toEqual({ ok: true, text: "Scaled" });
    expect(signalOf().aborted).toBe(true);
  });

  it("does not start background work its estimate would take past the limit", async () => {
    setup({ preferences: { payPerUse: { background: 0.001, chats: null, overall: null } } });

    const result = await host.runBackground({
      feature: "check-model",
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude",
      model: "claude-opus-5-5",
      systemPrompt: "s",
      prompt: "p",
      estimate: { input: 10_000, output: 2000 },
    });

    expect(result).toMatchObject({ ok: false, reason: "budget", message: expect.stringMatching(/would go past/) });
    expect(cliTurns.start).not.toHaveBeenCalled();
    expect(spending.ledger.at(-1)).toMatchObject({ event: "skipped", feature: "check-model", work: "background" });
  });

  it("runs background work as an unseen chat with only the read tools it asked for, and gives its answer", async () => {
    setup({});

    const running = host.runBackground({
      feature: "check-model",
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude",
      model: "haiku",
      systemPrompt: "You analyse themes.",
      prompt: "Themes: ...",
      tools: ["get_resource", "scale_workload", "open_view"],
      maxToolCalls: 1,
      estimate: { input: 100, output: 100 },
    });

    await flush();
    await flush();

    const [started, onEvent] = turn();

    expect(started).toMatchObject({ systemPrompt: "You analyse themes.", prompt: "Themes: ...", ephemeral: true });
    // The run's budget is its reservation: three times its estimate of 200 tokens at the highest Claude price, $8 and $40 per million.
    expect(started.maxBudgetUsd).toBeCloseTo(0.0144);
    expect(host.list()).toEqual([]);
    expect(host.toolsFor(started.chatId)?.map((tool) => tool.name)).toEqual(["get_resource"]);

    vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId }) =>
      host.resolveToolResult(callId, { ok: true, text: "{}" }),
    );
    expect(await host.callTool(started.chatId, "get_resource", {})).toEqual({ ok: true, text: "{}" });
    expect((await host.callTool(started.chatId, "get_resource", {})).text).toMatch(/No more tool calls/);

    onEvent({ kind: "text", text: '{"themes": []}' });
    onEvent({
      kind: "usage",
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
      final: true,
      costUsd: 0.001,
    });
    onEvent({ kind: "done" });

    expect(await running).toMatchObject({ ok: true, text: '{"themes": []}', entry: { costUsd: 0.001 } });
    expect(spending.ledger.at(-1)).toMatchObject({ feature: "check-model", work: "background", costUsd: 0.001 });
    expect(views.size).toBe(0);
    // It counts among the running agents while it runs, and "Stop all agents" would stop it.
    expect(vi.mocked(dependencies.sendRunning).mock.calls.map(([count]) => count)).toEqual([1, 0]);
  });

  it("gives two concurrent Claude background runs budgets that add up to at most the remainder", async () => {
    setup({ preferences: { payPerUse: { background: 1, chats: null, overall: null } } });

    const request = {
      feature: "check-model" as const,
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude" as const,
      model: "haiku",
      systemPrompt: "s",
      prompt: "p",
      // 100k input tokens at the highest Claude price ($8 per million) is $0.8: three times that passes the remainder.
      estimate: { input: 100_000, output: 0 },
    };
    const first = host.runBackground(request);
    const second = host.runBackground(request);

    await flush();
    await flush();

    expect(cliTurns.start).toHaveBeenCalledTimes(1);
    expect(turn(0)[0].maxBudgetUsd).toBeCloseTo(1);
    expect(await second).toMatchObject({ ok: false, reason: "budget" });

    turn(0)[1]({ kind: "done" });
    await first;
  });

  it("a run that fails with fetch failed records its error as the note", async () => {
    setup({});

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "send", chatId: id, text: "hi" });
    turn(0)[1]({ kind: "done", error: "fetch failed\n    at Object.fetch (node:internal)" });
    await flush();

    expect(spending.ledger).toEqual([
      expect.objectContaining({
        event: "failed",
        note: "failed: fetch failed",
        work: "chat",
        tokens: expect.anything(),
      }),
    ]);
  });

  it("records what a closed chat's running turn used", async () => {
    setup({});

    const { id } = host.create({ clusterId: "c1", clusterName: "kwok" });

    await host.command({ type: "send", chatId: id, text: "hi" });
    turn(0)[1]({
      kind: "usage",
      usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
      final: true,
      costUsd: 0.003,
    });
    await host.command({ type: "close", chatId: id });

    expect(spending.ledger).toEqual([
      expect.objectContaining({ work: "chat", costUsd: 0.003, note: "chat closed", chatId: id }),
    ]);
  });

  it("stops a background run past its maxTokens and returns what it used", async () => {
    setup({});

    const running = host.runBackground({
      feature: "check-model",
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude",
      model: "haiku",
      systemPrompt: "s",
      prompt: "p",
      estimate: { input: 100, output: 100 },
      maxTokens: 1000,
    });

    await flush();
    await flush();

    const [, onEvent] = turn();

    onEvent({ kind: "usage", usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0 }, final: false });
    expect(signalOf().aborted).toBe(false);

    onEvent({ kind: "usage", usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, final: true });
    expect(signalOf().aborted).toBe(true);

    onEvent({ kind: "done", error: "Stopped." });

    expect(await running).toMatchObject({
      ok: false,
      reason: "budget",
      message: expect.stringMatching(/1000 tokens/),
      entry: { tokens: { input: 900, output: 300 } },
    });
  });

  it("stops background work with Stop all agents", async () => {
    setup({});

    const running = host.runBackground({
      feature: "check-model",
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude",
      model: "haiku",
      systemPrompt: "s",
      prompt: "p",
      estimate: { input: 100, output: 100 },
    });

    await flush();
    await flush();
    expect(host.stopAll()).toBe(1);
    expect(signalOf().aborted).toBe(true);

    turn()[1]({ kind: "done", error: "Stopped." });

    expect(await running).toMatchObject({ ok: false, reason: "stopped" });
  });

  it("resolves stopped a background run that Stop all found waiting for the ledger", async () => {
    setup({});

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = spending.meter.ready.bind(spending.meter);

    vi.spyOn(spending.meter, "ready").mockImplementation(async () => {
      await gate;
      await ready();
    });

    const running = host.runBackground({
      feature: "check-model",
      clusterId: "c1",
      clusterName: "kwok",
      provider: "claude",
      model: "haiku",
      systemPrompt: "s",
      prompt: "p",
      estimate: { input: 100, output: 100 },
    });

    host.stopAll();
    release();

    expect(await running).toMatchObject({ ok: false, reason: "stopped" });
    expect(cliTurns.start).not.toHaveBeenCalled();
  });
});
