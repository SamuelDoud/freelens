/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { diffAiChat } from "../common/chat-delta";
import { aiSafetyRules, defaultAiSystemPrompt } from "../common/default-system-prompt";
import { runOpenAiTurn } from "../common/openai-agent";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../common/preferences";
import { aiProviderLabels } from "../common/providers";
import { findAiTool, getAvailableAiTools } from "../common/tools";

import type { AiChatCommand, AiToolResult, CreateAiChat } from "../common/channels";
import type { AiChatStateMessage } from "../common/chat-delta";
import type { AiChangeDetails, AiChatItem, AiChatSettings, AiChatSnapshot, NewAiChatItem } from "../common/chat-state";
import type { AiCliEvent } from "../common/cli-events";
import type { OpenAiMessage } from "../common/openai-agent";
import type { AiChatPlacement, AiChatPreferences } from "../common/preferences";
import type { AiCliProviderId, AiProviderId } from "../common/providers";
import type { AiCliTurns } from "./cli-turns";
import type { AiMuseSessions } from "./muse-acp";

/** The multiview a chat was opened in, with its clusters, which the chat's skills and survey cover. */
export interface AiChatMultiview {
  readonly id: string;
  readonly name: string;
  readonly clusterIds: readonly string[];
  readonly clusters: readonly { readonly id: string; readonly name: string }[];
}

/** A chat as the skills see it. */
export interface AiSkillsChat {
  readonly id: string;
  readonly clusterId: string;
  readonly clusterName: string;
  readonly multiview?: AiChatMultiview;
  /** The backend and model, e.g. "Claude Code (haiku)", which the records of skill changes name. */
  readonly agent: string;
  /** A run without a view, where nobody can approve anything in the chat. */
  readonly background: boolean;
  /**
   * Asks the user in the chat, as a change is asked for; `decided` settles the question when the
   * user decides elsewhere.
   */
  approve: (description: string, details: AiChangeDetails, decided: Promise<boolean>) => Promise<boolean>;
}

/** The user's skills: what a chat's instructions list, and the tools that run where the skills are. */
export interface AiChatSkills {
  handles: (toolName: string) => boolean;
  instructions: (chat: AiSkillsChat) => Promise<{ text: string; skills: readonly string[] }>;
  call: (chat: AiSkillsChat, toolName: string, args: unknown) => Promise<AiToolResult>;
}

export interface AiChatHostDependencies {
  preferences: () => AiChatPreferences;
  updatePreferences: (changes: Partial<AiChatPreferences>) => void;
  /** The command a CLI runs as on the host the CLIs run on; finding it may connect to that host. */
  resolveCommand: (provider: AiCliProviderId) => Promise<string | undefined>;
  cliTurns: AiCliTurns;
  muse: AiMuseSessions;
  mcpUrlFor: (chatId: string) => Promise<string>;
  mcpToken: () => string;
  /** Whether the cluster's frame is open in the main window, where the tools run. */
  hasClusterFrame: (clusterId: string) => boolean;
  sendState: (message: AiChatStateMessage) => void;
  sendClosed: (chatId: string) => void;
  /** Tells every window how many turns are running, whenever that changes. */
  sendRunning: (count: number) => void;
  sendToolCall: (call: {
    callId: string;
    chatId: string;
    clusterId: string;
    name: string;
    args: unknown;
    allowChanges: boolean;
    provider: string;
    model: string;
  }) => void;
  /** Posts to the configured OpenAI-compatible server's chat completions, for a chat's cluster. */
  postOpenAi: (clusterId: string, body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  openWindow: (chatId: string, title: string) => void;
  closeWindow: (chatId: string) => void;
  logInfo: (message: string) => void;
  /** The skills of the chats; without them the chats get none. */
  skills?: () => AiChatSkills;
}

interface ChatRecord {
  id: string;
  clusterId: string;
  clusterName: string;
  placement: AiChatPlacement;
  provider: AiProviderId;
  model: string;
  effort: string;
  allowChanges: boolean;
  running: boolean;
  items: AiChatItem[];
  /** The number of changes published, and the state the views were last sent. */
  seq: number;
  published?: AiChatSnapshot;
  sessions: Map<AiProviderId, string>;
  openAiHistory: OpenAiMessage[];
  abortController?: AbortController;
  approvals: Map<string, (approved: boolean) => void>;
  multiview?: AiChatMultiview;
  /** The names of the skills the chat's instructions listed last. */
  skills: readonly string[];
  /** A chat without a view, closed when its turn ends; see `runInBackground`. */
  background?: { readonly done: () => void };
}

// A tool runs in the cluster frame in a few seconds; this only catches a frame that never answers.
const toolCallTimeoutMs = 60_000;

let nextItemId = 0;
const newItemId = () => `item-${Date.now()}-${nextItemId++}`;

/**
 * The AI chats of the application. They live in the main process so that a chat can show in a
 * cluster frame's dock or right panel or in a window of its own, and move between them while it
 * runs. The tools still run in the cluster frame of the chat's cluster, which they read and drive.
 */
export class AiChatHost {
  private readonly chats = new Map<string, ChatRecord>();
  private readonly pendingToolCalls = new Map<
    string,
    { resolve: (result: AiToolResult) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private nextCallId = 0;
  private reportedRunning = 0;

  constructor(private readonly dependencies: AiChatHostDependencies) {}

  /** A new chat on a cluster; opened in a pane of a multiview, it gets the multiview's skills too. */
  create({ clusterId, clusterName, placement }: CreateAiChat, multiview?: AiChatMultiview): AiChatSnapshot {
    const preferences = this.dependencies.preferences();
    // The OpenAI-compatible backend is a choice only while a server is set up; without one a new chat
    // would fail on its first message.
    const provider =
      preferences.defaultProvider === "openai" && !isOpenAiConfigured(preferences)
        ? defaultAiChatPreferences.defaultProvider
        : preferences.defaultProvider;
    const chat: ChatRecord = {
      id: randomUUID(),
      clusterId,
      clusterName,
      placement: placement ?? preferences.placement,
      provider,
      model: preferences.providers[provider].defaultModel,
      effort: preferences.providers[provider].defaultEffort,
      allowChanges: false,
      running: false,
      items: [],
      seq: 0,
      sessions: new Map(),
      openAiHistory: [],
      approvals: new Map(),
      ...(multiview ? { multiview } : {}),
      skills: [],
    };

    this.chats.set(chat.id, chat);

    if (chat.placement === "window") {
      this.dependencies.openWindow(chat.id, this.windowTitle(chat));
    }

    this.publish(chat);

    return this.snapshot(chat);
  }

  /**
   * An agent turn without a view, for work nobody watches (the refresh of a generated skill): a chat
   * of its own with the default backend that no view lists, which ends with its turn. Its changes
   * of skills wait for the user on the Skills page.
   */
  runInBackground({
    clusterId,
    clusterName,
    multiview,
    prompt,
  }: {
    clusterId: string;
    clusterName: string;
    multiview?: AiChatMultiview;
    prompt: string;
  }): Promise<void> {
    const preferences = this.dependencies.preferences();
    const provider =
      preferences.defaultProvider === "openai" && !isOpenAiConfigured(preferences)
        ? defaultAiChatPreferences.defaultProvider
        : preferences.defaultProvider;

    return new Promise<void>((resolve) => {
      const chat: ChatRecord = {
        id: randomUUID(),
        clusterId,
        clusterName,
        placement: "bottom",
        provider,
        model: preferences.providers[provider].defaultModel,
        effort: preferences.providers[provider].defaultEffort,
        allowChanges: false,
        running: false,
        items: [],
        seq: 0,
        sessions: new Map(),
        openAiHistory: [],
        approvals: new Map(),
        ...(multiview ? { multiview } : {}),
        skills: [],
        background: { done: resolve },
      };

      this.chats.set(chat.id, chat);
      void this.send(chat, prompt);
    });
  }

  list(clusterId?: string): AiChatSnapshot[] {
    return [...this.chats.values()]
      .filter((chat) => !chat.background && (clusterId === undefined || chat.clusterId === clusterId))
      .map((chat) => this.snapshot(chat));
  }

  get(chatId: string): AiChatSnapshot | undefined {
    const chat = this.chats.get(chatId);

    return chat && !chat.background ? this.snapshot(chat) : undefined;
  }

  allowsChanges(chatId: string): boolean {
    return this.chats.get(chatId)?.allowChanges ?? false;
  }

  async command(command: AiChatCommand): Promise<void> {
    const chat = this.chats.get(command.chatId);

    if (!chat) {
      return;
    }

    switch (command.type) {
      case "send":
        return this.send(chat, command.text);
      case "stop":
        return this.stop(chat);
      case "settings":
        if (chat.running && this.refuseWhileRunning(chat, "change the backend, model or effort")) break;

        Object.assign(chat, command.settings satisfies Partial<AiChatSettings>);
        break;
      case "allow-changes":
        chat.allowChanges = command.allowChanges;
        break;
      case "approval":
        this.resolveApproval(chat, command.itemId, command.approved);
        break;
      case "move":
        return this.move(chat, command.placement);
      case "clear":
        if (chat.running && this.refuseWhileRunning(chat, "start a new chat")) break;

        this.rejectApprovals(chat);
        chat.items = [];
        chat.sessions.clear();
        chat.openAiHistory = [];
        this.dependencies.muse.close(chat.id);
        break;
      case "close":
        return this.close(chat);
    }

    this.publish(chat);
  }

  /** A change that would mismatch a running turn's session or backend: said in the chat, not done. */
  private refuseWhileRunning(chat: ChatRecord, what: string) {
    this.add(chat, { kind: "notice", tone: "error", text: `Wait for the answer or stop it to ${what}.` });

    return true;
  }

  /** The turns running now, in all chats. */
  runningCount(): number {
    return [...this.chats.values()].filter((chat) => chat.running).length;
  }

  /** Stops every running turn of every chat. Returns how many it stopped. */
  stopAll(): number {
    const running = [...this.chats.values()].filter((chat) => chat.running);

    for (const chat of running) {
      this.stop(chat);
      this.publish(chat);
    }

    return running.length;
  }

  /** Ends every chat: stops its turn and its agent process. For the quit of the application. */
  closeAll() {
    for (const chat of [...this.chats.values()]) {
      this.close(chat);
    }
  }

  /** The user closed a chat's window: the chat goes back to the dock of its cluster. */
  windowClosed(chatId: string) {
    const chat = this.chats.get(chatId);

    if (chat?.placement === "window") {
      chat.placement = "bottom";
      // Closing the window says the user does not want one: new chats open in the dock again.
      this.dependencies.updatePreferences({ placement: "bottom" });
      this.publish(chat);
    }
  }

  /** What a command-line agent reported for a chat. */
  applyCliEvent(chatId: string, event: AiCliEvent) {
    const chat = this.chats.get(chatId);

    if (!chat) {
      return;
    }

    switch (event.kind) {
      case "session":
        chat.sessions.set(chat.provider, event.sessionId);
        break;
      case "text":
        this.add(chat, { kind: "assistant", text: event.text });
        break;
      case "done":
        this.rejectApprovals(chat);
        chat.running = false;

        if (event.error) {
          this.add(chat, { kind: "notice", tone: "error", text: event.error });
        }

        if (chat.background) {
          if (event.error) {
            this.dependencies.logInfo(`[AI-CHAT]: a background run ended with an error: ${event.error}`);
          }

          this.close(chat);
          chat.background.done();

          return;
        }
        break;
      // Tool calls show as they are run, by callTool.
      default:
        break;
    }

    this.publish(chat);
  }

  /**
   * A tool call of a chat's backend: checked against "Allow changes", approved by the user when the
   * preferences ask for it, and run in the cluster frame of the chat's cluster.
   */
  async callTool(chatId: string, name: string, args: unknown): Promise<AiToolResult> {
    const chat = this.chats.get(chatId);
    const tool = findAiTool(name);

    if (!chat) {
      return { ok: false, text: "This chat was closed." };
    }

    if (!tool) {
      return { ok: false, text: `There is no tool ${name}.` };
    }

    if (tool.access === "change" && !chat.allowChanges) {
      return { ok: false, text: 'Changes are not allowed in this chat: the user has to tick "Allow changes".' };
    }

    const itemId = this.add(chat, { kind: "tool", name, args, status: "running" });

    this.publish(chat);

    const result = await this.runTool(chat, name, args);

    this.update(chat, itemId, { status: result.ok ? "done" : "failed", output: result.text });
    this.publish(chat);

    return result;
  }

  /**
   * A change tool's request for the user's approval, after its dry run. The host asks in the chat
   * when the preferences say to ask for each change, or when the tool must not go on without the
   * user's say. The call does not time out while the user decides.
   */
  async approveChange({
    callId,
    chatId,
    description,
    details,
    force,
  }: {
    callId: string;
    chatId: string;
    description: string;
    details: AiChangeDetails;
    force: boolean;
  }): Promise<{ approved: boolean; asked: boolean; decidedAt?: string }> {
    const chat = this.chats.get(chatId);

    if (!chat || !chat.allowChanges) {
      return { approved: false, asked: false };
    }

    if (!force && !this.dependencies.preferences().askBeforeEachChange) {
      return { approved: true, asked: false, decidedAt: new Date().toISOString() };
    }

    const pending = this.pendingToolCalls.get(callId);

    if (pending) {
      clearTimeout(pending.timer);
    }

    const approved = await this.requestApproval(chat, description, details);
    const decidedAt = new Date().toISOString();

    if (pending && this.pendingToolCalls.get(callId) === pending) {
      pending.timer = setTimeout(() => {
        this.pendingToolCalls.delete(callId);
        pending.resolve({ ok: false, text: `The cluster "${chat.clusterName}" did not answer the tool call in time.` });
      }, toolCallTimeoutMs);
    }

    return { approved, asked: true, decidedAt };
  }

  resolveToolResult(callId: string, result: AiToolResult) {
    const pending = this.pendingToolCalls.get(callId);

    if (pending) {
      clearTimeout(pending.timer);
      this.pendingToolCalls.delete(callId);
      pending.resolve(result);
    }
  }

  // A change tool asks for its approval itself (`approveChange`), once its dry run says what it does.
  private async runTool(chat: ChatRecord, name: string, args: unknown): Promise<AiToolResult> {
    const skills = this.dependencies.skills?.();

    if (skills?.handles(name)) {
      return skills.call(this.skillsChat(chat), name, args);
    }

    const target = this.toolCluster(chat, name, args);

    if ("error" in target) {
      return { ok: false, text: target.error };
    }

    if (!this.dependencies.hasClusterFrame(target.id)) {
      return {
        ok: false,
        text: `The cluster "${target.name}" is not open in Freelens. Ask the user to open it to let you use it.`,
      };
    }

    const callId = `${Date.now()}-${this.nextCallId++}`;

    return new Promise<AiToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingToolCalls.delete(callId);
        resolve({ ok: false, text: `The cluster "${chat.clusterName}" did not answer the tool call in time.` });
      }, toolCallTimeoutMs);

      this.pendingToolCalls.set(callId, { resolve, timer });
      this.dependencies.sendToolCall({
        callId,
        chatId: chat.id,
        clusterId: target.id,
        name,
        args,
        allowChanges: chat.allowChanges,
        provider: chat.provider,
        model: chat.model,
      });
    });
  }

  /**
   * The cluster a tool call reads. The survey of a chat opened in a multiview may name another
   * cluster of the multiview, whose frame is open in its pane.
   */
  private toolCluster(chat: ChatRecord, name: string, args: unknown): { id: string; name: string } | { error: string } {
    const wanted =
      name === "survey_cluster" && typeof args === "object" && args !== null
        ? (args as Record<string, unknown>).cluster
        : undefined;

    if (typeof wanted !== "string" || !wanted || wanted === chat.clusterName || wanted === chat.clusterId) {
      return { id: chat.clusterId, name: chat.clusterName };
    }

    const cluster = chat.multiview?.clusters.find((candidate) => candidate.name === wanted || candidate.id === wanted);

    return (
      cluster ?? {
        error: chat.multiview
          ? `"${wanted}" is not a cluster of the multiview "${chat.multiview.name}": ${chat.multiview.clusters.map((candidate) => candidate.name).join(", ")}.`
          : `This chat reads only the cluster "${chat.clusterName}".`,
      }
    );
  }

  private skillsChat(chat: ChatRecord): AiSkillsChat {
    const backend =
      chat.provider === "openai" ? this.dependencies.preferences().openAiLabel : aiProviderLabels[chat.provider];

    return {
      id: chat.id,
      clusterId: chat.clusterId,
      clusterName: chat.clusterName,
      ...(chat.multiview ? { multiview: chat.multiview } : {}),
      agent: chat.model ? `${backend} (${chat.model})` : backend,
      background: Boolean(chat.background),
      approve: (description, details, decided) => {
        const approval = this.requestApproval(chat, description, details);
        const itemId = chat.items[chat.items.length - 1].id;

        void decided.then((approved) => {
          this.resolveApproval(chat, itemId, approved);
          this.publish(chat);
        });

        return approval;
      },
    };
  }

  private async systemPrompt(chat: ChatRecord) {
    const custom = this.dependencies.preferences().systemPrompt.trim();
    const where = chat.multiview
      ? `The cluster open in Freelens is "${chat.clusterName}", in the multiview "${chat.multiview.name}" with the clusters ${chat.multiview.clusters.map((cluster) => `"${cluster.name}"`).join(", ")}.`
      : `The cluster open in Freelens is "${chat.clusterName}".`;
    const skills = await this.dependencies
      .skills?.()
      .instructions(this.skillsChat(chat))
      .catch(() => undefined);

    if (skills && skills.skills.join("\0") !== chat.skills.join("\0")) {
      chat.skills = skills.skills;
    }

    return [custom || defaultAiSystemPrompt, aiSafetyRules, where, ...(skills ? [skills.text] : [])].join("\n\n");
  }

  private async send(chat: ChatRecord, prompt: string) {
    const text = prompt.trim();

    if (!text || chat.running) {
      return;
    }

    this.add(chat, { kind: "user", text });
    chat.running = true;
    this.publish(chat);

    if (chat.provider === "openai") {
      return this.sendToOpenAi(chat, text);
    }

    let command: string | undefined;

    try {
      command = await this.dependencies.resolveCommand(chat.provider);
    } catch (error) {
      this.applyCliEvent(chat.id, { kind: "done", error: error instanceof Error ? error.message : String(error) });

      return;
    }

    if (!command) {
      this.applyCliEvent(chat.id, {
        kind: "done",
        error: `Freelens could not find the ${chat.provider} command. Install it, or set its path in Preferences → AI.`,
      });

      return;
    }

    const onEvent = (event: AiCliEvent) => this.applyCliEvent(chat.id, event);

    try {
      const mcpUrl = await this.dependencies.mcpUrlFor(chat.id);
      const turn = {
        chatId: chat.id,
        command,
        prompt: text,
        model: chat.model,
        effort: chat.effort,
        systemPrompt: await this.systemPrompt(chat),
        mcpUrl,
        mcpToken: this.dependencies.mcpToken(),
      };

      if (chat.provider === "muse") {
        await this.dependencies.muse.prompt(turn, onEvent);
      } else {
        this.dependencies.cliTurns.start(
          { ...turn, provider: chat.provider, resumeSessionId: chat.sessions.get(chat.provider) },
          onEvent,
        );
      }
    } catch (error) {
      // Without this the chat would stay "running" for good, with nothing said.
      onEvent({ kind: "done", error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async sendToOpenAi(chat: ChatRecord, text: string) {
    const abortController = new AbortController();

    chat.abortController = abortController;

    try {
      const systemPrompt = await this.systemPrompt(chat);

      await runOpenAiTurn(
        {
          systemPrompt,
          history: chat.openAiHistory,
          prompt: text,
          model: chat.model,
          effort: chat.effort,
        },
        {
          post: (body) => this.dependencies.postOpenAi(chat.clusterId, body, abortController.signal),
          execute: (name, args) => this.callTool(chat.id, name, args),
          tools: () => getAvailableAiTools(chat.allowChanges),
          onText: (answer) => {
            this.add(chat, { kind: "assistant", text: answer });
            this.publish(chat);
          },
          isStopped: () => abortController.signal.aborted,
        },
      );
      this.applyCliEvent(chat.id, { kind: "done" });
    } catch (error) {
      this.applyCliEvent(chat.id, {
        kind: "done",
        error: abortController.signal.aborted ? "Stopped." : error instanceof Error ? error.message : String(error),
      });
    } finally {
      chat.abortController = undefined;
    }
  }

  private stop(chat: ChatRecord) {
    this.rejectApprovals(chat);

    if (chat.provider === "openai") {
      chat.abortController?.abort();
    } else if (chat.provider === "muse") {
      this.dependencies.muse.stop(chat.id);
    } else {
      this.dependencies.cliTurns.stop(chat.id);
    }
  }

  private reportRunning() {
    const count = this.runningCount();

    if (count !== this.reportedRunning) {
      this.reportedRunning = count;
      this.dependencies.sendRunning(count);
    }
  }

  private move(chat: ChatRecord, placement: AiChatPlacement) {
    const previous = chat.placement;

    if (previous === placement) {
      return;
    }

    // One chat window at a time: a chat that had it goes back to the dock.
    if (placement === "window") {
      for (const other of this.chats.values()) {
        if (other !== chat && other.placement === "window") {
          other.placement = "bottom";
          this.publish(other);
        }
      }
    }

    chat.placement = placement;
    this.dependencies.updatePreferences({ placement });

    if (placement === "window") {
      this.dependencies.openWindow(chat.id, this.windowTitle(chat));
    } else if (previous === "window") {
      this.dependencies.closeWindow(chat.id);
    }

    this.publish(chat);
  }

  private close(chat: ChatRecord) {
    // An idle chat has nothing to stop; asking the turns anyway would leave a stop request behind for good.
    if (chat.running) {
      this.stop(chat);
    }

    this.dependencies.muse.close(chat.id);

    if (chat.placement === "window") {
      this.dependencies.closeWindow(chat.id);
    }

    this.chats.delete(chat.id);

    if (!chat.background) {
      this.dependencies.sendClosed(chat.id);
    }

    this.reportRunning();
  }

  private windowTitle(chat: ChatRecord) {
    return `AI chat — ${chat.clusterName}`;
  }

  private requestApproval(chat: ChatRecord, description: string, details?: AiChangeDetails): Promise<boolean> {
    const itemId = this.add(chat, { kind: "approval", description, state: "pending", ...(details ? { details } : {}) });

    this.publish(chat);

    return new Promise((resolve) => chat.approvals.set(itemId, resolve));
  }

  private resolveApproval(chat: ChatRecord, itemId: string, approved: boolean) {
    const resolve = chat.approvals.get(itemId);

    if (resolve) {
      chat.approvals.delete(itemId);
      this.update(chat, itemId, { state: approved ? "approved" : "rejected" });
      resolve(approved);
    }
  }

  private rejectApprovals(chat: ChatRecord) {
    for (const itemId of [...chat.approvals.keys()]) {
      this.resolveApproval(chat, itemId, false);
    }
  }

  private add(chat: ChatRecord, item: NewAiChatItem): string {
    const id = item.id ?? newItemId();

    chat.items.push({ ...item, id } as AiChatItem);

    return id;
  }

  private update(chat: ChatRecord, itemId: string, changes: Partial<AiChatItem>) {
    chat.items = chat.items.map((item) => (item.id === itemId ? ({ ...item, ...changes } as AiChatItem) : item));
  }

  private snapshot(chat: ChatRecord): AiChatSnapshot {
    return {
      id: chat.id,
      clusterId: chat.clusterId,
      clusterName: chat.clusterName,
      placement: chat.placement,
      provider: chat.provider,
      model: chat.model,
      effort: chat.effort,
      allowChanges: chat.allowChanges,
      running: chat.running,
      items: [...chat.items],
      seq: chat.seq,
      ...(chat.multiview ? { multiview: chat.multiview.name } : {}),
      skills: chat.skills,
    };
  }

  /**
   * Tells the views what changed since they were last told: the whole chat the first time, then the
   * items added or replaced and the settings changed, which do not grow with the chat. A view that
   * missed one asks for the whole chat (`get`).
   */
  private publish(chat: ChatRecord) {
    this.reportRunning();

    // A tool call or an OpenAI turn can end after its chat was closed; the views must not get it back.
    if (this.chats.get(chat.id) !== chat || chat.background) {
      return;
    }

    const state = this.snapshot(chat);

    if (!chat.published) {
      chat.published = state;
      this.dependencies.sendState({ kind: "snapshot", snapshot: state });

      return;
    }

    const delta = diffAiChat(chat.published, state, chat.seq + 1);

    if (!delta) {
      return;
    }

    chat.seq = delta.seq;
    chat.published = { ...state, seq: delta.seq };
    this.dependencies.sendState({ kind: "delta", delta });
  }
}
