/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySpendMeter } from "../../ai-spending/main/test-utils/memory-spend-meter";
import { applyAiChatDelta } from "../common/chat-delta";
import { defaultAiChatPreferences } from "../common/preferences";
import { AiChatHost } from "./chat-host";

import type { AiChatSnapshot } from "../common/chat-state";
import type { AiChatPreferences } from "../common/preferences";
import type { AiChatHostDependencies } from "./chat-host";
import type { AiCliTurns } from "./cli-turns";
import type { AiMuseSessions } from "./muse-acp";

describe("AiChatHost", () => {
  let preferences: AiChatPreferences;
  let dependencies: AiChatHostDependencies;
  let host: AiChatHost;
  let snapshots: AiChatSnapshot[];
  let views: Map<string, AiChatSnapshot>;
  let frames: Set<string>;
  let cliTurns: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };

  const last = () => snapshots[snapshots.length - 1];

  beforeEach(() => {
    preferences = { ...defaultAiChatPreferences };
    snapshots = [];
    views = new Map();
    frames = new Set(["cluster-1"]);
    cliTurns = { start: vi.fn(), stop: vi.fn() };
    dependencies = {
      preferences: () => preferences,
      updatePreferences: (changes) => {
        preferences = { ...preferences, ...changes };
      },
      resolveCommand: async (provider) => `/usr/local/bin/${provider}`,
      cliTurns: cliTurns as unknown as AiCliTurns,
      muse: { prompt: vi.fn(), stop: vi.fn(), close: vi.fn() } as unknown as AiMuseSessions,
      mcpUrlFor: async (chatId) => `http://127.0.0.1:1/mcp/${chatId}`,
      mcpToken: () => "token",
      hasClusterFrame: (clusterId) => frames.has(clusterId),
      // What a view that has been listening since the chat was created shows after each message.
      sendState: (message) => {
        if (message.kind === "snapshot") {
          views.set(message.snapshot.id, message.snapshot);
          snapshots.push(message.snapshot);

          return;
        }

        const next = applyAiChatDelta(views.get(message.delta.chatId)!, message.delta);

        if (!next) {
          throw new Error(`The delta ${message.delta.seq} does not follow the chat`);
        }

        views.set(next.id, next);
        snapshots.push(next);
      },
      sendClosed: vi.fn(),
      sendRunning: vi.fn(),
      sendToolCall: vi.fn(),
      postOpenAi: vi.fn(),
      openWindow: vi.fn(),
      closeWindow: vi.fn(),
      logInfo: () => {},
      spending: memorySpendMeter().meter,
      musePlanUsage: async () => [],
    };
    host = new AiChatHost(dependencies);
  });

  it("creates a chat with the preferred backend and placement, and changes off", () => {
    preferences = { ...preferences, defaultProvider: "codex", placement: "right" };

    const chat = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    expect(chat).toMatchObject({
      provider: "codex",
      placement: "right",
      allowChanges: false,
      running: false,
      items: [],
    });
    expect(host.list("cluster-1").map(({ id }) => id)).toEqual([chat.id]);
    expect(host.list("other")).toEqual([]);
  });

  it("does not start a chat on the OpenAI-compatible backend when no server is set up", () => {
    preferences = { ...preferences, defaultProvider: "openai" };

    expect(host.create({ clusterId: "cluster-1", clusterName: "homelab" }).provider).toBe("claude");
  });

  it("refuses a change tool while the chat does not allow changes, without reaching the cluster", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    const result = await host.callTool(id, "delete_resource", { kind: "Pod", name: "p", namespace: "a" });

    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/Allow changes/);
    expect(dependencies.sendToolCall).not.toHaveBeenCalled();
  });

  describe("a chat of several clusters, opened from a Combined multiview", () => {
    const clusters = [
      { id: "cluster-1", name: "alpha" },
      { id: "cluster-2", name: "gamma" },
    ];
    const create = () => host.create({ clusterId: "multiview-m1", clusterName: "Fleet", clusters });

    beforeEach(() => {
      frames.add("cluster-2");
      vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId, clusterId }) =>
        host.resolveToolResult(callId, { ok: true, text: `pods of ${clusterId}` }),
      );
    });

    it("opens in a window of its own, and in no cluster's frame", () => {
      const chat = create();

      expect(chat.placement).toBe("window");
      expect(chat.clusters).toEqual(clusters);
      expect(host.list("cluster-1")).toEqual([]);
    });

    it("gives every tool a cluster argument, limited to its clusters, and a tool that lists them", () => {
      const { id } = create();
      const tools = host.toolsOf(id);
      const listResources = tools.find(({ name }) => name === "list_resources")!;

      expect(tools[0].name).toBe("list_clusters");
      expect(listResources.inputSchema.properties.cluster).toMatchObject({ enum: ["alpha", "gamma"] });
      expect(tools.some(({ access }) => access === "navigate")).toBe(false);
    });

    it("runs a tool in the frame of the cluster it names, without the cluster argument", async () => {
      const { id } = create();

      const result = await host.callTool(id, "list_resources", { kind: "Pod", cluster: "gamma" });

      expect(result).toEqual({ ok: true, text: "pods of cluster-2" });
      expect(dependencies.sendToolCall).toHaveBeenCalledWith(
        expect.objectContaining({ clusterId: "cluster-2", args: { kind: "Pod" } }),
      );
    });

    it("asks which cluster when a call names none, and refuses one outside the chat", async () => {
      const { id } = create();

      const none = await host.callTool(id, "list_resources", { kind: "Pod" });
      const outside = await host.callTool(id, "list_resources", { kind: "Pod", cluster: "homelab" });

      expect(none).toEqual({
        ok: false,
        text: expect.stringMatching(/Which cluster\? This chat covers "alpha", "gamma"/),
      });
      expect(outside.ok).toBe(false);
      expect(outside.text).toMatch(/no cluster "homelab"/);
      expect(dependencies.sendToolCall).not.toHaveBeenCalled();
    });

    it("lists its clusters, and whether each is open", async () => {
      frames.delete("cluster-2");

      const { id } = create();

      expect(await host.callTool(id, "list_clusters", {})).toEqual({
        ok: true,
        text: "alpha: connected\ngamma: not open in Freelens",
      });
    });
  });

  it("runs a tool in the chat's cluster frame and shows it in the chat", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId }) =>
      host.resolveToolResult(callId, { ok: true, text: "3 Pods" }),
    );

    const result = await host.callTool(id, "list_resources", { kind: "Pod" });

    expect(result).toEqual({ ok: true, text: "3 Pods" });
    expect(dependencies.sendToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: id, clusterId: "cluster-1", name: "list_resources", allowChanges: false }),
    );
    expect(last().items).toEqual([
      expect.objectContaining({ kind: "tool", name: "list_resources", status: "done", output: "3 Pods" }),
    ]);
  });

  it("says when the chat's cluster is not open, instead of waiting", async () => {
    const { id } = host.create({ clusterId: "cluster-2", clusterName: "staging" });

    const result = await host.callTool(id, "list_resources", { kind: "Pod" });

    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/"staging" is not open in Freelens/);
    expect(dependencies.sendToolCall).not.toHaveBeenCalled();
  });

  it("asks for approval of each change, with its dry run, when the preferences say so", async () => {
    preferences = { ...preferences, askBeforeEachChange: true };

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const details = { dryRun: { result: "allowed" as const }, dryRunText: "Allowed by admission in a dry run" };

    await host.command({ type: "allow-changes", chatId: id, allowChanges: true });

    const asked = host.approveChange({
      callId: "c1",
      chatId: id,
      description: "Delete Pod a/p",
      details,
      force: false,
    });
    const approval = last().items.find((item) => item.kind === "approval");

    expect(approval).toMatchObject({ description: "Delete Pod a/p", details, state: "pending" });

    await host.command({ type: "approval", chatId: id, itemId: approval!.id, approved: false });

    expect(await asked).toMatchObject({ approved: false, asked: true });

    const second = host.approveChange({
      callId: "c2",
      chatId: id,
      description: "Delete Pod a/p",
      details,
      force: false,
    });
    const secondApproval = last().items.filter((item) => item.kind === "approval")[1];

    await host.command({ type: "approval", chatId: id, itemId: secondApproval.id, approved: true });

    expect(await second).toMatchObject({ approved: true, asked: true, decidedAt: expect.any(String) });
  });

  it("approves a change without asking when the chat allows changes, unless the change needs the user's say", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const details = { dryRun: { result: "allowed" as const }, dryRunText: "Allowed" };

    expect(
      await host.approveChange({ callId: "c1", chatId: id, description: "d", details, force: false }),
    ).toMatchObject({ approved: false });

    await host.command({ type: "allow-changes", chatId: id, allowChanges: true });

    expect(
      await host.approveChange({ callId: "c1", chatId: id, description: "d", details, force: false }),
    ).toMatchObject({ approved: true, asked: false });

    const forced = host.approveChange({ callId: "c2", chatId: id, description: "d", details, force: true });
    const approval = last().items.find((item) => item.kind === "approval");

    await host.command({ type: "approval", chatId: id, itemId: approval!.id, approved: true });

    expect(await forced).toMatchObject({ approved: true, asked: true });
  });

  it("moves a chat between placements, one window at a time, and remembers the choice", async () => {
    const first = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const second = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "move", chatId: first.id, placement: "window" });

    expect(dependencies.openWindow).toHaveBeenCalledWith(first.id, "AI chat — homelab");
    expect(preferences.placement).toBe("window");

    await host.command({ type: "move", chatId: second.id, placement: "window" });

    expect(host.get(first.id)?.placement).toBe("bottom");
    expect(host.get(second.id)?.placement).toBe("window");

    await host.command({ type: "move", chatId: second.id, placement: "right" });

    expect(dependencies.closeWindow).toHaveBeenCalledWith(second.id);
    expect(host.get(second.id)?.placement).toBe("right");
  });

  it("brings a chat back to the dock when the user closes its window", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab", placement: "window" });

    preferences = { ...preferences, placement: "window" };
    host.windowClosed(id);

    expect(host.get(id)?.placement).toBe("bottom");
    expect(preferences.placement).toBe("bottom");
  });

  it("sends a turn to the CLI, continuing its session, and records what it reports", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "which pods fail?" });

    expect(last().running).toBe(true);
    expect(cliTurns.start).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "claude",
        command: "/usr/local/bin/claude",
        prompt: "which pods fail?",
        resumeSessionId: undefined,
      }),
      expect.any(Function),
    );

    host.applyCliEvent(id, { kind: "session", sessionId: "s-1" });
    host.applyCliEvent(id, { kind: "text", text: "None." });
    host.applyCliEvent(id, { kind: "done" });

    expect(last()).toMatchObject({ running: false });
    expect(last().items.map((item) => item.kind)).toEqual(["user", "assistant"]);

    await host.command({ type: "send", chatId: id, text: "and now?" });

    expect(cliTurns.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ resumeSessionId: "s-1" }),
      expect.any(Function),
    );
  });

  it("explains a CLI that is not installed", async () => {
    dependencies.resolveCommand = async () => undefined;
    host = new AiChatHost(dependencies);

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "hi" });

    expect(last().running).toBe(false);
    expect(last().items[1]).toMatchObject({ kind: "notice", tone: "error" });
    expect(cliTurns.start).not.toHaveBeenCalled();
  });

  it("closes a chat and tells the views", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "close", chatId: id });

    expect(host.get(id)).toBeUndefined();
    expect(dependencies.sendClosed).toHaveBeenCalledWith(id);
  });

  it("stops the turns of every chat when the application quits, and not those of an idle chat", async () => {
    const idle = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const busy = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: busy.id, text: "hi" });
    host.closeAll();

    expect(host.list()).toEqual([]);
    expect(cliTurns.stop).toHaveBeenCalledTimes(1);
    expect(cliTurns.stop).toHaveBeenCalledWith(busy.id);
    expect(dependencies.muse.close).toHaveBeenCalledWith(idle.id);
    expect(dependencies.muse.close).toHaveBeenCalledWith(busy.id);
  });

  it("stops every running turn of every chat at once, whatever its backend", async () => {
    const first = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const second = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const museChat = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const idle = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "settings", chatId: museChat.id, settings: { provider: "muse" } });
    await host.command({ type: "send", chatId: first.id, text: "hi" });
    await host.command({ type: "send", chatId: second.id, text: "hi" });
    await host.command({ type: "send", chatId: museChat.id, text: "hi" });

    expect(host.runningCount()).toBe(3);
    expect(host.stopAll()).toBe(3);
    expect(cliTurns.stop).toHaveBeenCalledWith(first.id);
    expect(cliTurns.stop).toHaveBeenCalledWith(second.id);
    expect(dependencies.muse.stop).toHaveBeenCalledWith(museChat.id);
    expect(cliTurns.stop).not.toHaveBeenCalledWith(idle.id);
  });

  it("tells the windows how many turns run when the number changes", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "hi" });

    expect(dependencies.sendRunning).toHaveBeenLastCalledWith(1);

    host.applyCliEvent(id, { kind: "done" });

    expect(dependencies.sendRunning).toHaveBeenLastCalledWith(0);
    expect(dependencies.sendRunning).toHaveBeenCalledTimes(2);
  });

  it("does not bring a closed chat back when its running tool call ends", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    let callId = "";

    vi.mocked(dependencies.sendToolCall).mockImplementation((call) => {
      callId = call.callId;
    });

    const running = host.callTool(id, "list_resources", { kind: "Pod" });

    await host.command({ type: "close", chatId: id });

    const published = snapshots.length;

    host.resolveToolResult(callId, { ok: true, text: "3 Pods" });
    await running;

    expect(snapshots).toHaveLength(published);
  });

  it("ends a turn that could not start, with the reason in the chat", async () => {
    dependencies.mcpUrlFor = async () => {
      throw new Error("listen EADDRINUSE");
    };
    host = new AiChatHost(dependencies);

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "hi" });

    expect(last().running).toBe(false);
    expect(last().items[1]).toMatchObject({ kind: "notice", tone: "error", text: "listen EADDRINUSE" });
  });

  it("ends a Muse turn whose process could not start", async () => {
    vi.mocked(dependencies.muse.prompt).mockRejectedValue(new Error("spawn muse ENOENT"));
    preferences = { ...preferences, defaultProvider: "muse" };

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "hi" });

    expect(last().running).toBe(false);
    expect(last().items[1]).toMatchObject({ kind: "notice", tone: "error", text: "spawn muse ENOENT" });
  });

  it("refuses a backend change and a new chat while a turn runs, saying so in the chat", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await host.command({ type: "send", chatId: id, text: "hi" });
    await host.command({ type: "settings", chatId: id, settings: { provider: "codex", model: "m", effort: "" } });
    await host.command({ type: "clear", chatId: id });

    expect(last()).toMatchObject({ provider: "claude", running: true });
    expect(last().items.map((item) => item.kind)).toEqual(["user", "notice", "notice"]);
    expect(last().items[1]).toMatchObject({ tone: "error" });
  });
});
