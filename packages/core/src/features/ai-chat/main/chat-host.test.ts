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
  let cliTurns: { start: ReturnType<typeof vi.fn> };

  const last = () => snapshots[snapshots.length - 1];
  /** A tool call or an approval belongs to a turn that runs: this starts one on the CLI mock, which never ends it. */
  const running = async (id: string) => host.command({ type: "send", chatId: id, text: "go" });
  /** A change tool call sent to the cluster frame and not answered yet: what the frame's approval request names. */
  const callChange = async (id: string) => {
    let callId = "";

    vi.mocked(dependencies.sendToolCall).mockImplementation((call) => {
      callId = call.callId;
    });

    const answer = host.callTool(id, "delete_resource", { kind: "Pod", name: "p", namespace: "a" });

    return { callId: () => callId, answer };
  };

  beforeEach(() => {
    preferences = { ...defaultAiChatPreferences };
    snapshots = [];
    views = new Map();
    frames = new Set(["cluster-1"]);
    cliTurns = { start: vi.fn() };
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

  it("starts a new chat on a CLI that is installed when the preferred one is missing", () => {
    preferences = { ...preferences, defaultProvider: "claude" };
    host = new AiChatHost({
      ...dependencies,
      cliInstalled: (provider) => ({ claude: false, codex: true, muse: false })[provider],
    });

    expect(host.create({ clusterId: "cluster-1", clusterName: "homelab" }).provider).toBe("codex");
  });

  it("keeps the preferred CLI while discovery has not finished", () => {
    preferences = { ...preferences, defaultProvider: "muse" };
    host = new AiChatHost({ ...dependencies, cliInstalled: () => undefined });

    expect(host.create({ clusterId: "cluster-1", clusterName: "homelab" }).provider).toBe("muse");
  });

  it("does not start a chat on the OpenAI-compatible backend when no server is set up", () => {
    preferences = { ...preferences, defaultProvider: "openai" };

    expect(host.create({ clusterId: "cluster-1", clusterName: "homelab" }).provider).toBe("claude");
  });

  it("offers the tools of an optional view only while it is on, and refuses them while it is off", async () => {
    let features = new Set<"trafficMap">();

    host = new AiChatHost({ ...dependencies, toolFeatures: () => features });

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const offered = () => host.toolsFor(id)?.map(({ name }) => name);

    expect(offered()).not.toContain("gateway_route_for");

    await running(id);

    const refused = await host.callTool(id, "gateway_route_for", { host: "shop.example.com" });

    expect(refused).toEqual({
      ok: false,
      text: "gateway_route_for is not available: the user has turned its view off.",
    });
    expect(dependencies.sendToolCall).not.toHaveBeenCalled();

    features = new Set(["trafficMap"]);

    expect(offered()).toContain("gateway_route_for");
  });

  it("offers network_reachability only while reachability is on, apart from the traffic map", () => {
    let features = new Set<"trafficMap" | "reachability">(["trafficMap"]);

    host = new AiChatHost({ ...dependencies, toolFeatures: () => features });

    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
    const offered = () => host.toolsFor(id)?.map(({ name }) => name);

    expect(offered()).toContain("gateway_route_for");
    expect(offered()).not.toContain("network_reachability");

    features = new Set(["reachability"]);

    expect(offered()).toContain("network_reachability");
    expect(offered()).not.toContain("gateway_route_for");
  });

  it("offers gpu_health only to a chat whose cluster has GPU nodes", async () => {
    const gpuClusters = new Set(["cluster-2"]);

    host = new AiChatHost({
      ...dependencies,
      clusterFeatures: (clusterId) => new Set(gpuClusters.has(clusterId) ? (["gpus"] as const) : []),
    });

    const withoutGpus = host.create({ clusterId: "cluster-1", clusterName: "homelab" }).id;
    const withGpus = host.create({ clusterId: "cluster-2", clusterName: "gpus" }).id;
    const offered = (id: string) => host.toolsFor(id)?.map(({ name }) => name);

    expect(offered(withoutGpus)).not.toContain("gpu_health");
    expect(offered(withGpus)).toContain("gpu_health");

    await running(withoutGpus);

    expect(await host.callTool(withoutGpus, "gpu_health", {})).toEqual({
      ok: false,
      text: "gpu_health is not available: the cluster has no GPU nodes.",
    });

    gpuClusters.add("cluster-1");

    expect(offered(withoutGpus)).toContain("gpu_health");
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

      await running(id);

      const result = await host.callTool(id, "list_resources", { kind: "Pod", cluster: "gamma" });

      expect(result).toEqual({ ok: true, text: "pods of cluster-2" });
      expect(dependencies.sendToolCall).toHaveBeenCalledWith(
        expect.objectContaining({ clusterId: "cluster-2", args: { kind: "Pod" } }),
      );
    });

    it("asks which cluster when a call names none, and refuses one outside the chat", async () => {
      const { id } = create();

      await running(id);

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

      await running(id);

      expect(await host.callTool(id, "list_clusters", {})).toEqual({
        ok: true,
        text: "alpha: connected\ngamma: not open in Freelens",
      });
    });
  });

  describe("a fleet chat, opened from one cluster's Skills page", () => {
    const candidates = [
      { id: "cluster-1", name: "alpha" },
      { id: "cluster-2", name: "gamma" },
      { id: "cluster-3", name: "delta" },
    ];

    beforeEach(() => {
      frames.add("cluster-2");
      vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId, clusterId }) =>
        host.resolveToolResult(callId, { ok: true, text: `survey of ${clusterId}` }),
      );
    });

    it("covers only the clusters that have a view, and stays in the place of its own cluster", () => {
      const chat = host.create({ clusterId: "cluster-1", clusterName: "alpha", clusters: candidates, fleet: true });

      expect(chat.clusters).toEqual([candidates[0], candidates[1]]);
      expect(chat.placement).toBe(preferences.placement);
      expect(host.list("cluster-1")).toHaveLength(1);
    });

    it("surveys another cluster in that cluster's frame", async () => {
      const { id } = host.create({ clusterId: "cluster-1", clusterName: "alpha", clusters: candidates, fleet: true });

      await running(id);

      expect(await host.callTool(id, "survey_cluster", { cluster: "gamma" })).toEqual({
        ok: true,
        text: "survey of cluster-2",
      });
      expect(dependencies.sendToolCall).toHaveBeenCalledWith(expect.objectContaining({ clusterId: "cluster-2" }));
    });

    it("is an ordinary chat of its cluster when no other is connected", () => {
      frames.delete("cluster-2");

      const chat = host.create({ clusterId: "cluster-1", clusterName: "alpha", clusters: candidates, fleet: true });

      expect(chat.clusters).toEqual([candidates[0]]);
    });
  });

  it("runs a tool in the chat's cluster frame and shows it in the chat", async () => {
    const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

    await running(id);
    vi.mocked(dependencies.sendToolCall).mockImplementation(({ callId }) =>
      host.resolveToolResult(callId, { ok: true, text: "3 Pods" }),
    );

    const result = await host.callTool(id, "list_resources", { kind: "Pod" });

    expect(result).toEqual({ ok: true, text: "3 Pods" });
    expect(dependencies.sendToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: id, clusterId: "cluster-1", name: "list_resources", allowChanges: false }),
    );
    expect(last().items.at(-1)).toEqual(
      expect.objectContaining({ kind: "tool", name: "list_resources", status: "done", output: "3 Pods" }),
    );
  });

  it("says when the chat's cluster is not open, instead of waiting", async () => {
    const { id } = host.create({ clusterId: "cluster-2", clusterName: "staging" });

    await running(id);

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
    await running(id);

    const first = await callChange(id);
    const asked = host.approveChange({
      callId: first.callId(),
      chatId: id,
      description: "Delete Pod a/p",
      details,
      force: false,
    });
    const approval = last().items.find((item) => item.kind === "approval");

    expect(approval).toMatchObject({ description: "Delete Pod a/p", details, state: "pending" });

    await host.command({ type: "approval", chatId: id, itemId: approval!.id, approved: false });

    expect(await asked).toMatchObject({ approved: false, asked: true });

    const next = await callChange(id);
    const second = host.approveChange({
      callId: next.callId(),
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
    await running(id);

    const first = await callChange(id);

    expect(
      await host.approveChange({ callId: first.callId(), chatId: id, description: "d", details, force: false }),
    ).toMatchObject({ approved: true, asked: false });

    const next = await callChange(id);
    const forced = host.approveChange({ callId: next.callId(), chatId: id, description: "d", details, force: true });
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
      expect.any(AbortSignal),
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
      expect.any(AbortSignal),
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
    expect(cliTurns.start).toHaveBeenCalledTimes(1);
    expect(cliTurns.start.mock.calls[0][2].aborted).toBe(true);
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
    expect(cliTurns.start.mock.calls.map((call) => call[2].aborted)).toEqual([true, true]);
    expect(vi.mocked(dependencies.muse.prompt).mock.calls[0][2].aborted).toBe(true);
    expect(host.runningCount()).toBe(3);
    expect(idle.running).toBe(false);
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

    await running(id);

    const call = host.callTool(id, "list_resources", { kind: "Pod" });

    await host.command({ type: "close", chatId: id });

    const published = snapshots.length;

    host.resolveToolResult(callId, { ok: true, text: "3 Pods" });
    await call;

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

  describe("Stop all agents", () => {
    const details = { dryRun: { result: "allowed" as const }, dryRunText: "Allowed" };
    const gate = () => {
      let open: () => void = () => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });

      return { opened, open };
    };

    it.each([
      [
        "resolveCommand",
        (opened: Promise<void>) => {
          dependencies.resolveCommand = async (provider) => (await opened, `/usr/local/bin/${provider}`);
        },
      ],
      [
        "mcpUrlFor",
        (opened: Promise<void>) => {
          dependencies.mcpUrlFor = async (chatId) => (await opened, `http://127.0.0.1:1/mcp/${chatId}`);
        },
      ],
      [
        "skills().instructions",
        (opened: Promise<void>) => {
          dependencies.skills = () => ({
            handles: () => false,
            instructions: async () => (await opened, { text: "", skills: [] }),
            call: async () => ({ ok: true, text: "" }),
          });
        },
      ],
    ])("a turn stopped while it starts never starts its CLI (%s)", async (_gate, hold) => {
      const { opened, open } = gate();

      hold(opened);
      host = new AiChatHost(dependencies);

      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
      const sending = host.command({ type: "send", chatId: id, text: "scale it" });

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(host.stopAll()).toBe(1);

      open();
      await sending;

      expect(cliTurns.start).not.toHaveBeenCalled();
      expect(last().running).toBe(false);
      expect(last().items.at(-1)).toMatchObject({ kind: "notice", text: "Stopped." });
    });

    it("lets the next turn of a chat run after a stop that found nothing to stop", async () => {
      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      host.stopAll();
      await host.command({ type: "send", chatId: id, text: "hi" });

      expect(cliTurns.start).toHaveBeenCalledTimes(1);
      expect((cliTurns.start.mock.calls[0][2] as AbortSignal).aborted).toBe(false);
    });

    it("hands the CLI the signal of the turn, aborted by a stop", async () => {
      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      await running(id);

      const signal = cliTurns.start.mock.calls[0][2] as AbortSignal;

      expect(signal.aborted).toBe(false);

      host.stopAll();

      expect(signal.aborted).toBe(true);
    });

    it("refuses a tool call of a stopped turn", async () => {
      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      await running(id);
      await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
      host.stopAll();

      const result = await host.callTool(id, "list_resources", { kind: "Pod" });

      expect(result).toMatchObject({ ok: false, text: expect.stringMatching(/Stopped/) });
      expect(dependencies.sendToolCall).not.toHaveBeenCalled();
    });

    it("does not approve a change whose turn was stopped after the call was sent", async () => {
      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
      await running(id);

      const call = await callChange(id);

      host.stopAll();

      expect(await call.answer).toMatchObject({ ok: false, text: expect.stringMatching(/Stopped/) });
      expect(
        await host.approveChange({ callId: call.callId(), chatId: id, description: "d", details, force: false }),
      ).toEqual({ approved: false, asked: false, stopped: true });
    });

    it("does not approve a change whose tool call timed out", async () => {
      vi.useFakeTimers();

      try {
        const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

        await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
        await running(id);

        const call = await callChange(id);

        await vi.advanceTimersByTimeAsync(61_000);

        expect(await call.answer).toMatchObject({ ok: false, text: expect.stringMatching(/did not answer/) });
        expect(
          await host.approveChange({ callId: call.callId(), chatId: id, description: "d", details, force: false }),
        ).toMatchObject({ approved: false, stopped: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not approve a change on another chat's call", async () => {
      const first = host.create({ clusterId: "cluster-1", clusterName: "homelab" });
      const second = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      await host.command({ type: "allow-changes", chatId: first.id, allowChanges: true });
      await host.command({ type: "allow-changes", chatId: second.id, allowChanges: true });
      await running(first.id);

      const call = await callChange(first.id);

      expect(
        await host.approveChange({ callId: call.callId(), chatId: second.id, description: "d", details, force: false }),
      ).toMatchObject({ approved: false, stopped: true });
    });

    it("rejects a change waiting for the user when the turn is stopped", async () => {
      preferences = { ...preferences, askBeforeEachChange: true };

      const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

      await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
      await running(id);

      const call = await callChange(id);
      const asked = host.approveChange({
        callId: call.callId(),
        chatId: id,
        description: "d",
        details,
        force: false,
      });

      host.stopAll();

      expect(await asked).toMatchObject({ approved: false });
    });

    describe("on the OpenAI-compatible backend", () => {
      const toolCall = {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: "call-1", type: "function", function: { name: "scale_workload", arguments: "{}" } },
                { id: "call-2", type: "function", function: { name: "scale_workload", arguments: "{}" } },
              ],
            },
          },
        ],
      };

      beforeEach(() => {
        preferences = {
          ...preferences,
          defaultProvider: "openai",
          openAiEndpoint: { kind: "url", url: "http://llm.invalid" },
        };
      });

      it("does not dispatch a tool call of a reply that arrived after the stop, says Stopped., and answers the call ids next time", async () => {
        const { id } = host.create({ clusterId: "cluster-1", clusterName: "homelab" });

        await host.command({ type: "allow-changes", chatId: id, allowChanges: true });
        vi.mocked(dependencies.postOpenAi).mockImplementationOnce(async () => {
          host.stopAll();

          return toolCall;
        });
        await host.command({ type: "send", chatId: id, text: "scale web to 7" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(dependencies.sendToolCall).not.toHaveBeenCalled();
        expect(last().running).toBe(false);
        expect(last().items.at(-1)).toMatchObject({ kind: "notice", text: "Stopped." });

        vi.mocked(dependencies.postOpenAi).mockResolvedValueOnce({ choices: [{ message: { content: "ok" } }] });
        await host.command({ type: "send", chatId: id, text: "again" });
        await new Promise((resolve) => setTimeout(resolve, 10));

        const messages = (
          vi.mocked(dependencies.postOpenAi).mock.calls[1][1] as { messages: { role: string; tool_call_id?: string }[] }
        ).messages;

        expect(messages.filter(({ role }) => role === "tool").map((message) => message.tool_call_id)).toEqual([
          "call-1",
          "call-2",
        ]);
      });
    });
  });
  describe("chat titles", () => {
    const create = (clusterId = "cluster-1") => host.create({ clusterId, clusterName: "homelab" });
    const rename = (chatId: string, title: string) => host.command({ type: "rename", chatId, title });

    it("names the chats open on a cluster AI chat, AI chat 2 and so on, and reuses a freed name", async () => {
      const first = create();
      const second = create();
      const third = create();

      expect([first, second, third].map(({ title }) => title)).toEqual(["AI chat", "AI chat 2", "AI chat 3"]);
      expect(create("other").title).toBe("AI chat");

      await host.command({ type: "close", chatId: second.id });

      expect(create().title).toBe("AI chat 2");
    });

    it("mirrors a rename to the views", async () => {
      const { id } = create();

      await rename(id, "  Failing pods ");

      expect(last().title).toBe("Failing pods");
      expect(host.get(id)?.title).toBe("Failing pods");
    });

    it("gives a chat whose name was emptied a free default name again", async () => {
      const first = create();
      const second = create();

      await rename(second.id, "mine");
      await rename(second.id, "  ");

      expect(host.get(second.id)?.title).toBe("AI chat 2");

      await rename(first.id, "");

      expect(host.get(first.id)?.title).toBe("AI chat");
    });

    it("takes a short title from the first message, without a model call", async () => {
      const { id } = create();

      await host.command({
        type: "send",
        chatId: id,
        text: "Which pods in the payments namespace are restarting and why does it happen?",
      });

      expect(host.get(id)?.title).toBe("Which pods in the payments…");
      expect(dependencies.postOpenAi).not.toHaveBeenCalled();
    });

    /** Chats whose turns end at once, with a reply, so that a second message and a clear are accepted. */
    const answering = () => {
      preferences = {
        ...preferences,
        defaultProvider: "openai",
        openAiEndpoint: { kind: "url", url: "http://llm.invalid" },
      };
      vi.mocked(dependencies.postOpenAi).mockResolvedValue({ choices: [{ message: { content: "ok" } }] });
    };

    it("keeps the title of a later message out of it", async () => {
      answering();

      const { id } = create();

      await host.command({ type: "send", chatId: id, text: "first question" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await host.command({ type: "send", chatId: id, text: "second question" });

      expect(host.get(id)?.items.filter(({ kind }) => kind === "user")).toHaveLength(2);

      expect(host.get(id)?.title).toBe("first question");
    });

    it("does not overwrite a name the user gave, before or after the first message", async () => {
      const early = create();
      const late = create();

      await rename(early.id, "Mine");
      await host.command({ type: "send", chatId: early.id, text: "hello there" });
      await host.command({ type: "send", chatId: late.id, text: "hello there" });
      await rename(late.id, "Renamed");

      expect(host.get(early.id)?.title).toBe("Mine");
      expect(host.get(late.id)?.title).toBe("Renamed");
    });

    it("takes the default name again when an automatically named chat is cleared", async () => {
      answering();

      const { id } = create();

      await host.command({ type: "send", chatId: id, text: "hello there" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await host.command({ type: "clear", chatId: id });

      expect(host.get(id)?.title).toBe("AI chat");
    });

    it("titles the window with the chat's title and cluster", () => {
      preferences = { ...preferences, placement: "window" };

      const { id } = create();

      expect(dependencies.openWindow).toHaveBeenCalledWith(id, "AI chat — homelab");
    });
  });
});
