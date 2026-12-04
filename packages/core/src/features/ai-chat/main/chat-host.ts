/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { diffAiChat } from "../common/chat-delta";
import { aiSafetyRules, defaultAiSystemPrompt } from "../common/default-system-prompt";
import { runOpenAiTurn } from "../common/openai-agent";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../common/preferences";
import { findAiTool, getChatAiTools, listClustersTool, resolveToolCluster } from "../common/tools";

import type { AiChatCluster, AiChatCommand, AiToolResult, CreateAiChat } from "../common/channels";
import type { AiChatStateMessage } from "../common/chat-delta";
import type { AiChangeDetails, AiChatItem, AiChatSettings, AiChatSnapshot, NewAiChatItem } from "../common/chat-state";
import type { AiCliEvent } from "../common/cli-events";
import type { OpenAiMessage } from "../common/openai-agent";
import type { AiChatPlacement, AiChatPreferences } from "../common/preferences";
import type { AiCliProviderId, AiProviderId } from "../common/providers";
import type { AiCliTurns } from "./cli-turns";
import type { AiMuseSessions } from "./muse-acp";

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
}

interface ChatRecord {
  id: string;
  clusterId: string;
  clusterName: string;
  /** The clusters of a chat of several clusters, which its tools pick from. */
  clusters?: readonly AiChatCluster[];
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

  create({ clusterId, clusterName, clusters, placement }: CreateAiChat): AiChatSnapshot {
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
      ...(clusters?.length ? { clusters } : {}),
      // A chat of several clusters shows in no cluster's frame.
      placement: clusters?.length ? "window" : (placement ?? preferences.placement),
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
    };

    this.chats.set(chat.id, chat);

    if (chat.placement === "window") {
      this.dependencies.openWindow(chat.id, this.windowTitle(chat));
    }

    this.publish(chat);

    return this.snapshot(chat);
  }

  list(clusterId?: string): AiChatSnapshot[] {
    return [...this.chats.values()]
      .filter((chat) => clusterId === undefined || chat.clusterId === clusterId)
      .map((chat) => this.snapshot(chat));
  }

  /** The tools a chat's model is given now. */
  toolsOf(chatId: string) {
    const chat = this.chats.get(chatId);

    return getChatAiTools(
      chat?.allowChanges ?? false,
      chat?.clusters?.map(({ name }) => name),
    );
  }

  get(chatId: string): AiChatSnapshot | undefined {
    const chat = this.chats.get(chatId);

    return chat && this.snapshot(chat);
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

    if (chat.clusters && tool.access === "navigate") {
      return { ok: false, text: `${name} drives a cluster's own view, which a chat of several clusters does not.` };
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
    const clusters = chat.clusters ?? [{ id: chat.clusterId, name: chat.clusterName }];

    if (name === listClustersTool.name) {
      return {
        ok: true,
        text: clusters
          .map(
            ({ id, name: clusterName }) =>
              `${clusterName}: ${this.dependencies.hasClusterFrame(id) ? "connected" : "not open in Freelens"}`,
          )
          .join("\n"),
      };
    }

    // A chat of several clusters runs each call in the frame of the cluster it names, and only there.
    const target = chat.clusters ? resolveToolCluster(chat.clusters, args) : { clusterId: chat.clusterId, args };

    if ("error" in target) {
      return { ok: false, text: target.error };
    }

    const cluster = clusters.find(({ id }) => id === target.clusterId);
    const clusterName = cluster?.name ?? chat.clusterName;

    if (!this.dependencies.hasClusterFrame(target.clusterId)) {
      return {
        ok: false,
        text: `The cluster "${clusterName}" is not open in Freelens. Ask the user to open it to let you use it.`,
      };
    }

    const callId = `${Date.now()}-${this.nextCallId++}`;

    return new Promise<AiToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingToolCalls.delete(callId);
        resolve({ ok: false, text: `The cluster "${clusterName}" did not answer the tool call in time.` });
      }, toolCallTimeoutMs);

      this.pendingToolCalls.set(callId, { resolve, timer });
      this.dependencies.sendToolCall({
        callId,
        chatId: chat.id,
        clusterId: target.clusterId,
        name,
        args: target.args,
        allowChanges: chat.allowChanges,
        provider: chat.provider,
        model: chat.model,
      });
    });
  }

  private systemPrompt(chat: ChatRecord) {
    const custom = this.dependencies.preferences().systemPrompt.trim();

    const scope = chat.clusters
      ? `This chat covers the clusters of the multiview "${chat.clusterName}": ${chat.clusters.map(({ name }) => `"${name}"`).join(", ")}. Every tool takes the cluster it reads or changes as \`cluster\`; each cluster is reached with its own connection and permissions. Name the cluster of everything you report.`
      : `The cluster open in Freelens is "${chat.clusterName}".`;

    return `${custom || defaultAiSystemPrompt}\n\n${aiSafetyRules}\n\n${scope}`;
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
        systemPrompt: this.systemPrompt(chat),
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
      await runOpenAiTurn(
        {
          systemPrompt: this.systemPrompt(chat),
          history: chat.openAiHistory,
          prompt: text,
          model: chat.model,
          effort: chat.effort,
        },
        {
          post: (body) =>
            this.dependencies.postOpenAi(chat.clusters?.[0]?.id ?? chat.clusterId, body, abortController.signal),
          execute: (name, args) => this.callTool(chat.id, name, args),
          tools: () => this.toolsOf(chat.id),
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
    this.dependencies.sendClosed(chat.id);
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
      ...(chat.clusters ? { clusters: chat.clusters } : {}),
      placement: chat.placement,
      provider: chat.provider,
      model: chat.model,
      effort: chat.effort,
      allowChanges: chat.allowChanges,
      running: chat.running,
      items: [...chat.items],
      seq: chat.seq,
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
    if (this.chats.get(chat.id) !== chat) {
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
