/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import { AiChatHost } from "../../ai-chat/main/chat-host";
import { memorySpendMeter } from "../../ai-spending/main/test-utils/memory-spend-meter";
import { chatSkills } from "./chat-skills";
import { SkillsLibrary } from "./skills-library";
import { defaultSkillsState, SkillsService } from "./skills-service";
import { UserSkillsLibrary } from "./user-skills-library";

import type { AiChatSnapshot } from "../../ai-chat/common/chat-state";
import type { AiChatHostDependencies } from "../../ai-chat/main/chat-host";
import type { AiCliTurns } from "../../ai-chat/main/cli-turns";
import type { AiMuseSessions } from "../../ai-chat/main/muse-acp";
import type { SkillScope } from "../common/scopes";

const text = (name: string, body = "Body\n") => `---\nname: ${name}\ndescription: About ${name}.\n---\n\n${body}`;

describe("the skills of the AI chats", () => {
  let root: string;
  let library: SkillsLibrary;
  let service: SkillsService;
  let host: AiChatHost;
  let views: Map<string, AiChatSnapshot>;
  let cliTurns: { start: ReturnType<typeof vi.fn> };
  let sendToolCall: ReturnType<typeof vi.fn<AiChatHostDependencies["sendToolCall"]>>;
  const cluster: SkillScope = { kind: "cluster", id: "c1", name: "alpha" };
  const multiview = {
    id: "m1",
    name: "fleet",
    clusterIds: ["c1", "c2"],
    clusters: [
      { id: "c1", name: "alpha" },
      { id: "c2", name: "beta" },
    ],
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "chat-skills-"));
    library = new SkillsLibrary(() => root);
    let state = defaultSkillsState;
    let id = 0;

    service = new SkillsService({
      library,
      loadState: () => state,
      saveState: (next) => {
        state = next;
      },
      sharedSkills: async () => [],
      notifyChanged: () => {},
      now: () => new Date("2026-12-04T10:00:00Z"),
      newId: () => `p${++id}`,
    });
    views = new Map();
    cliTurns = { start: vi.fn() };
    sendToolCall = vi.fn<AiChatHostDependencies["sendToolCall"]>();

    const dependencies: AiChatHostDependencies = {
      preferences: () => ({ ...defaultAiChatPreferences, defaultProvider: "claude" }),
      updatePreferences: () => {},
      resolveCommand: async (provider) => `/usr/bin/${provider}`,
      cliTurns: cliTurns as unknown as AiCliTurns,
      muse: { prompt: vi.fn(), stop: vi.fn(), close: vi.fn() } as unknown as AiMuseSessions,
      mcpUrlFor: async (chatId) => `http://127.0.0.1:1/mcp/${chatId}`,
      mcpToken: () => "token",
      hasClusterFrame: () => true,
      sendState: (message) => {
        if (message.kind === "snapshot") views.set(message.snapshot.id, message.snapshot);
        else views.set(message.delta.chatId, { ...views.get(message.delta.chatId)!, ...message.delta.settings });
      },
      sendClosed: vi.fn(),
      sendRunning: vi.fn(),
      sendToolCall,
      postOpenAi: vi.fn(),
      openWindow: vi.fn(),
      closeWindow: vi.fn(),
      logInfo: () => {},
      skills: () => chatSkills(service),
      spending: memorySpendMeter().meter,
      musePlanUsage: async () => [],
    };

    host = new AiChatHost(dependencies);
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  const itemsOf = (chatId: string) => host.get(chatId)?.items ?? [];
  /** Tools run only inside a running turn: this starts one on the CLI mock, which never ends it. */
  const running = async (chatId: string) => host.command({ type: "send", chatId, text: "go" });

  it("lists the chat's skills in its instructions, with the multiview's when opened in one of its panes", async () => {
    await library.write({ kind: "multiview", id: "m1", name: "fleet" }, "fleet-map", text("fleet-map"), {
      author: "you",
      reason: "",
    });
    await library.write(cluster, "runbook", text("runbook"), { author: "you", reason: "" });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" }, multiview);

    await host.command({ type: "send", chatId: chat.id, text: "hello" });

    const { systemPrompt } = cliTurns.start.mock.calls[0][0] as { systemPrompt: string };

    expect(systemPrompt).toContain('in the multiview "fleet" with the clusters "alpha", "beta"');
    expect(systemPrompt).toContain("fleet-map (Multiview fleet): About fleet-map.");
    expect(systemPrompt).toContain("runbook (Cluster alpha): About runbook.");
    expect(systemPrompt).not.toContain("Body");
    expect(host.get(chat.id)).toMatchObject({
      multiview: "fleet",
      skills: expect.arrayContaining(["fleet-map", "runbook"]),
    });
  });

  it("counts only the user's own skills for the chat, not the built-in ones the agent can read", async () => {
    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });

    await host.command({ type: "send", chatId: chat.id, text: "hello" });

    const { systemPrompt } = cliTurns.start.mock.calls[0][0] as { systemPrompt: string };

    expect(systemPrompt).toContain("generate-freelens-skill");
    expect(host.get(chat.id)?.skills).toEqual([]);
  });

  it("reads a skill in the main process, without the cluster frame", async () => {
    await library.write(cluster, "runbook", text("runbook", "Restart the frontend first.\n"), {
      author: "you",
      reason: "",
    });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const result = await host.callTool(chat.id, "read_skill", { name: "runbook" });

    expect(result).toMatchObject({ ok: true, text: expect.stringContaining("Restart the frontend first.") });
    expect(sendToolCall).not.toHaveBeenCalled();
    expect(itemsOf(chat.id)).toContainEqual(
      expect.objectContaining({ kind: "tool", name: "read_skill", status: "done" }),
    );
  });

  it("lists the user's own skills with Use my skills on, and reads one and its files", async () => {
    const folder = join(root, "home", ".claude", "skills");
    let state = defaultSkillsState;

    await mkdir(join(folder, "deploy-checklist", "references"), { recursive: true });
    await writeFile(join(folder, "deploy-checklist", "SKILL.md"), text("deploy-checklist", "Run scripts/check.sh.\n"));
    await writeFile(join(folder, "deploy-checklist", "references", "rollout.md"), "Watch the rollout.\n");
    service = new SkillsService({
      library,
      userLibrary: new UserSkillsLibrary(() => join(root, "home")),
      loadState: () => state,
      saveState: (next) => {
        state = next;
      },
      sharedSkills: async () => [],
      notifyChanged: () => {},
      now: () => new Date("2026-12-04T10:00:00Z"),
      newId: () => "p1",
    });
    await service.setUserSkills({ enabled: true, folders: [folder] });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });

    await running(chat.id);

    const { systemPrompt } = cliTurns.start.mock.calls[0][0] as { systemPrompt: string };

    expect(systemPrompt).toContain("  - deploy-checklist: About deploy-checklist.");
    expect(host.get(chat.id)?.skills).toEqual(["deploy-checklist"]);
    expect(await host.callTool(chat.id, "read_skill", { name: "deploy-checklist" })).toMatchObject({
      ok: true,
      text: expect.stringMatching(/Run scripts\/check.sh[\s\S]*read_skill\(name, file\): references\/rollout.md/),
    });
    expect(
      await host.callTool(chat.id, "read_skill", { name: "deploy-checklist", file: "references/rollout.md" }),
    ).toMatchObject({ ok: true, text: "Watch the rollout.\n" });
    expect(await host.callTool(chat.id, "read_skill", { name: "deploy-checklist", file: "../../x" })).toMatchObject({
      ok: false,
    });
  });

  it("asks the user in the chat with the diff, and saves the change once approved", async () => {
    await library.write(cluster, "runbook", text("runbook"), { author: "you", reason: "" });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const pending = host.callTool(chat.id, "propose_skill_edit", {
      scope: "cluster",
      skill: "runbook",
      edits: [{ old: "Body", new: "Restart the frontend first." }],
      reason: "learned during the outage",
    });

    await vi.waitFor(() => expect(itemsOf(chat.id).some((item) => item.kind === "approval")).toBe(true));

    const approval = itemsOf(chat.id).find((item) => item.kind === "approval");

    expect(approval).toMatchObject({
      description: "Skill edit Cluster alpha › runbook: learned during the outage",
      details: { diff: expect.stringContaining("+Restart the frontend first.") },
    });

    await host.command({ type: "approval", chatId: chat.id, itemId: approval!.id, approved: true });

    expect(await pending).toMatchObject({ ok: true, text: expect.stringMatching(/approved/) });
    expect((await library.read(cluster, "runbook"))?.text).toContain("Restart the frontend first.");
  });

  it("settles the question in the chat when the user decides on the Skills page", async () => {
    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const pending = host.callTool(chat.id, "propose_skill_edit", {
      scope: "global",
      skill: "naming",
      content: "Deployments are named <team>-<app>.",
      description: "Naming conventions of every cluster.",
      reason: "seen on alpha",
    });

    await vi.waitFor(() => expect(service.pending([{ kind: "global" }])).toHaveLength(1));
    await service.decide(service.pending([{ kind: "global" }])[0].id, false);

    expect(await pending).toMatchObject({ ok: true, text: expect.stringMatching(/rejected/) });
    expect(itemsOf(chat.id).find((item) => item.kind === "approval")).toMatchObject({ state: "rejected" });
    expect(await library.read({ kind: "global" }, "naming")).toBeUndefined();
  });

  it("tells the chat that a proposal replaced by a later one was not saved", async () => {
    await library.write(cluster, "runbook", text("runbook"), { author: "you", reason: "" });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const propose = (edit: string) =>
      host.callTool(chat.id, "propose_skill_edit", {
        scope: "cluster",
        skill: "runbook",
        edits: [{ old: "Body", new: edit }],
        reason: "x",
      });
    const first = propose("First");

    await vi.waitFor(() => expect(service.pending([cluster])).toHaveLength(1));

    const second = propose("Second");

    await vi.waitFor(() => expect(itemsOf(chat.id).filter((item) => item.kind === "approval")).toHaveLength(2));
    expect(await first).toMatchObject({ ok: true, text: expect.stringMatching(/nothing was saved|not saved/) });

    const approvals = itemsOf(chat.id).filter((item) => item.kind === "approval");

    await host.command({ type: "approval", chatId: chat.id, itemId: approvals[1].id, approved: true });
    expect(await second).toMatchObject({ ok: true, text: expect.stringMatching(/saved/) });
    expect((await library.read(cluster, "runbook"))?.text).toContain("Second");
  });

  it("saves the raw content of a generated section when a proposal copies what read_skill returned", async () => {
    const generated = `<!-- freelens:generated namespaces -->\n- 3 namespaces\n<!-- /freelens:generated -->\n`;

    await library.write(cluster, "overview", text("overview", `Mine\n${generated}`), { author: "you", reason: "" });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const read = await host.callTool(chat.id, "read_skill", { name: "overview" });

    expect(read.text).toContain("BEGIN-CLUSTER-DATA-");

    const pending = host.callTool(chat.id, "propose_skill_edit", {
      scope: "cluster",
      skill: "overview",
      content: read.text.replace("Mine", "Mine, edited"),
      reason: "x",
    });

    await vi.waitFor(() => expect(itemsOf(chat.id).some((item) => item.kind === "approval")).toBe(true));
    await host.command({
      type: "approval",
      chatId: chat.id,
      itemId: itemsOf(chat.id).find((item) => item.kind === "approval")!.id,
      approved: true,
    });
    await pending;

    const saved = (await library.read(cluster, "overview"))?.text ?? "";

    expect(saved).toContain(`Mine, edited\n${generated}`);
    expect(saved).not.toContain("CLUSTER-DATA");
  });

  it("does not say saved when the user approves a card whose proposal is gone", async () => {
    await library.write(cluster, "runbook", text("runbook"), { author: "you", reason: "" });

    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);
    const pending = host.callTool(chat.id, "propose_skill_edit", {
      scope: "cluster",
      skill: "runbook",
      edits: [{ old: "Body", new: "Gone" }],
      reason: "x",
    });

    await vi.waitFor(() => expect(itemsOf(chat.id).some((item) => item.kind === "approval")).toBe(true));
    // Dropped from the pending list without a decision, as an eviction did.
    (service as unknown as { state: { proposals: unknown[] } }).state.proposals = [];

    const approval = itemsOf(chat.id).find((item) => item.kind === "approval")!;

    await host.command({ type: "approval", chatId: chat.id, itemId: approval.id, approved: true });
    expect(await pending).toMatchObject({ text: expect.stringMatching(/not saved|nothing was saved/) });
    expect((await library.read(cluster, "runbook"))?.text).not.toContain("Gone");
  });

  it("refuses the multiview scope outside a multiview, and an invalid change", async () => {
    const chat = host.create({ clusterId: "c1", clusterName: "alpha" });
    await running(chat.id);

    expect(
      await host.callTool(chat.id, "propose_skill_edit", { scope: "multiview", skill: "x", content: "y", reason: "z" }),
    ).toMatchObject({
      ok: false,
      text: expect.stringMatching(/not in a multiview/),
    });
    expect(
      await host.callTool(chat.id, "propose_skill_edit", {
        scope: "cluster",
        skill: "new-one",
        content: "no front matter",
        reason: "z",
      }),
    ).toMatchObject({ ok: false, text: expect.stringMatching(/description/) });
  });

  it("surveys another cluster of the chat's multiview in that cluster's frame", async () => {
    const chat = host.create({ clusterId: "c1", clusterName: "alpha" }, multiview);
    await running(chat.id);

    void host.callTool(chat.id, "survey_cluster", { cluster: "beta" });
    await vi.waitFor(() => expect(sendToolCall).toHaveBeenCalled());
    expect(sendToolCall.mock.calls[0][0]).toMatchObject({ clusterId: "c2", name: "survey_cluster" });

    expect(await host.callTool(chat.id, "survey_cluster", { cluster: "gamma" })).toMatchObject({
      ok: false,
      text: expect.stringMatching(/not a cluster of the multiview "fleet": alpha, beta/),
    });
  });

  it("runs a refresh in the background, without a view, and leaves its change for the Skills page", async () => {
    const run = host.runBackground({
      feature: "skill-generation",
      clusterId: "c1",
      clusterName: "alpha",
      provider: "claude",
      model: "haiku",
      prompt: "Refresh",
      tools: ["propose_skill_edit", "read_skill"],
      maxToolCalls: 5,
      estimate: { input: 1000, output: 1000 },
    });

    await vi.waitFor(() => expect(cliTurns.start).toHaveBeenCalled());

    const chatId = (cliTurns.start.mock.calls[0][0] as { chatId: string }).chatId;

    expect(host.list()).toEqual([]);
    expect(views.size).toBe(0);
    expect(
      await host.callTool(chatId, "propose_skill_edit", {
        scope: "cluster",
        skill: "cluster-overview",
        content: "Overview",
        description: "The cluster alpha.",
        reason: "refresh",
      }),
    ).toMatchObject({ ok: true, text: expect.stringMatching(/waits for the user/) });
    expect(service.pending([cluster])[0].author).toMatch(/^scheduled refresh by Claude Code/);

    // "Stop all agents" stops it like any other turn.
    expect(host.runningCount()).toBe(1);
    expect(host.stopAll()).toBe(1);
    expect((cliTurns.start.mock.calls[0][2] as AbortSignal).aborted).toBe(true);

    host.applyCliEvent(chatId, { kind: "done", error: "Stopped." });
    await run;
    expect(host.runningCount()).toBe(0);
    expect(host.get(chatId)).toBeUndefined();
  });
});
