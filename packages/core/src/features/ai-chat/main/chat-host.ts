/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { countedTokens } from "../../ai-spending/common/prices";
import { diffAiChat } from "../common/chat-delta";
import { cleanChatTitle, defaultChatTitle, newChatTitle, titleFromMessage } from "../common/chat-title";
import { aiSafetyRules, defaultAiSystemPrompt } from "../common/default-system-prompt";
import { runOpenAiTurn } from "../common/openai-agent";
import { defaultAiChatPreferences, isOpenAiConfigured } from "../common/preferences";
import { aiCliProviderIds, aiProviderLabels } from "../common/providers";
import {
  aiTools,
  findAiTool,
  getChatAiTools,
  isAiToolOffered,
  listClustersTool,
  resolveToolCluster,
} from "../common/tools";

import type { AiLedgerEntry, AiPlanWindow, AiWork } from "../../ai-spending/common/accounting";
import type { AiBackgroundRunRequest, AiBackgroundRunResult } from "../../ai-spending/common/state";
import type { AiMeteredRun, AiRunInfo, AiSpendMeter } from "../../ai-spending/main/spend-meter";
import type { AiChatCluster, AiChatCommand, AiToolResult, CreateAiChat } from "../common/channels";
import type { AiChatStateMessage } from "../common/chat-delta";
import type {
  AiChangeDetails,
  AiChatItem,
  AiChatMultiview,
  AiChatSettings,
  AiChatSnapshot,
  NewAiChatItem,
} from "../common/chat-state";
import type { AiCliEvent } from "../common/cli-events";
import type { OpenAiMessage } from "../common/openai-agent";
import type { AiChatPlacement, AiChatPreferences } from "../common/preferences";
import type { AiCliProviderId, AiProviderId } from "../common/providers";
import type { AiToolFeature, AiToolSpec } from "../common/tools";
import type { AiCliTurns } from "./cli-turns";
import type { AiMuseSessions } from "./muse-acp";

export type { AiChatMultiview } from "../common/chat-state";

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
  /** Whether a CLI was found where the CLIs run; undefined while that is not known yet. */
  cliInstalled?: (provider: AiCliProviderId) => boolean | undefined;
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
  /** The spend limiter, which every model run of Freelens passes. */
  spending: AiSpendMeter;
  /** How much of Muse's allowance is used: Muse does not say so in its stream. */
  musePlanUsage: () => Promise<readonly AiPlanWindow[]>;
  /** The optional views the user has on, whose tools the chats are given; none without it. */
  toolFeatures?: () => ReadonlySet<AiToolFeature>;
  /** What a cluster has that some tools need, such as GPUs; nothing without it. */
  clusterFeatures?: (clusterId: string) => ReadonlySet<AiToolFeature>;
}

/** What a chat that runs background work, rather than a chat of the user, carries. */
interface BackgroundWork {
  readonly request: AiBackgroundRunRequest;
  readonly tools: readonly AiToolSpec[];
  toolCalls: number;
  readonly texts: string[];
  timedOut?: boolean;
  resolve?: (result: AiBackgroundRunResult) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface ChatTurn {
  readonly abort: AbortController;
  /** The backend runs the turn and ends it itself: until then a stop ends the turn here. */
  started: boolean;
}

interface ChatRecord {
  id: string;
  clusterId: string;
  clusterName: string;
  /** The clusters of a chat of several clusters, which its tools pick from. */
  clusters?: readonly AiChatCluster[];
  title: string;
  /** Who named the chat: the first message names an unnamed chat, and never one the user renamed. */
  titleSource: "default" | "message" | "user";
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
  /**
   * The turn that runs now. Stopping it aborts `abort`, which everything the turn waits on or runs
   * answers to: its startup steps, its CLI or model request, its tool calls and their approvals.
   */
  turn?: ChatTurn;
  approvals: Map<string, (approved: boolean) => void>;
  /** The metered model run of the turn that runs now */
  run?: AiMeteredRun;
  /** Why the spend limiter stopped the turn that runs now */
  budgetStop?: string;
  /** Change tools being applied now: the limiter never stops a turn in the middle of one. */
  changesInFlight: number;
  /** The user let this chat go on past its spending limit. */
  allowedPastLimit: boolean;
  /** The message the spending limit held back, sent when the user lets the chat go on */
  heldPrompt?: string;
  /** The chat was warned that it is near its spending limit. */
  warned: boolean;

  multiview?: AiChatMultiview;
  /** A chat about all the connected clusters, kept in the place of the cluster it was opened from. */
  fleet?: boolean;
  /** The names of the user's own skills the chat's instructions listed last. */
  skills: readonly string[];
  /** Background work: a chat no view shows, which ends with its first turn. */
  background?: BackgroundWork;
}

// A tool runs in the cluster frame in a few seconds; this only catches a frame that never answers.
const toolCallTimeoutMs = 60_000;
const defaultBackgroundTimeoutMs = 5 * 60_000;
const musePlanTimeoutMs = 10_000;

const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T) =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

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
    {
      resolve: (result: AiToolResult) => void;
      timer: ReturnType<typeof setTimeout>;
      chatId: string;
      signal: AbortSignal;
      /** The change was approved: a stop lets it finish and be recorded. */
      approved: boolean;
    }
  >();
  private nextCallId = 0;
  /** Counts the stops of all agents, for background runs that wait for the ledger before they have a turn. */
  private stopAllGeneration = 0;
  private reportedRunning = 0;

  constructor(private readonly dependencies: AiChatHostDependencies) {}

  /**
   * The backend of a new chat: the preferred one when it can answer, else the first CLI found where
   * the CLIs run, else the OpenAI-compatible server when one is set up. The OpenAI-compatible backend
   * is a choice only while a server is set up, and a CLI only once it was not found missing.
   */
  private newChatProvider(preferences: AiChatPreferences): AiProviderId {
    const usable = (provider: AiProviderId) =>
      provider === "openai" ? isOpenAiConfigured(preferences) : this.dependencies.cliInstalled?.(provider) !== false;
    const preferred =
      preferences.defaultProvider === "openai" && !isOpenAiConfigured(preferences)
        ? defaultAiChatPreferences.defaultProvider
        : preferences.defaultProvider;

    if (usable(preferred)) {
      return preferred;
    }

    return (
      aiCliProviderIds.find((provider) => this.dependencies.cliInstalled?.(provider) === true) ??
      (isOpenAiConfigured(preferences) ? "openai" : preferred)
    );
  }

  /**
   * A new chat on a cluster; opened in a pane of a multiview, it gets the multiview's skills too. A
   * chat of a Combined multiview covers its `clusters`, and its tools pick one of them.
   */
  create(
    { clusterId, clusterName, clusters: candidates, fleet, placement }: CreateAiChat,
    multiview?: AiChatMultiview,
  ): AiChatSnapshot {
    const clusters = fleet ? candidates?.filter(({ id }) => this.dependencies.hasClusterFrame(id)) : candidates;
    const preferences = this.dependencies.preferences();
    // The OpenAI-compatible backend is a choice only while a server is set up; without one a new chat
    // would fail on its first message.
    const provider = this.newChatProvider(preferences);
    const chat: ChatRecord = {
      id: randomUUID(),
      clusterId,
      clusterName,
      ...(clusters?.length ? { clusters } : {}),
      ...(fleet ? { fleet } : {}),
      title: this.newTitle(clusterId),
      titleSource: "default",
      // A chat of several clusters shows in no cluster's frame.
      placement: clusters?.length && !fleet ? "window" : (placement ?? preferences.placement),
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
      changesInFlight: 0,
      allowedPastLimit: false,
      warned: false,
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

  list(clusterId?: string): AiChatSnapshot[] {
    return [...this.chats.values()]
      .filter((chat) => !chat.background && (clusterId === undefined || chat.clusterId === clusterId))
      .map((chat) => this.snapshot(chat));
  }

  /** The tools a chat's model is given now. */
  toolsOf(chatId: string) {
    const chat = this.chats.get(chatId);

    return getChatAiTools(
      chat?.allowChanges ?? false,
      chat?.clusters?.map(({ name }) => name),
      this.toolFeatures(chat),
    );
  }

  /** The views the user has on, and what any of the chat's clusters has. */
  private toolFeatures(chat?: { readonly clusterId: string; readonly clusters?: readonly AiChatCluster[] }) {
    const features = new Set(this.dependencies.toolFeatures?.() ?? []);
    const clusterIds = chat ? (chat.clusters?.map(({ id }) => id) ?? [chat.clusterId]) : [];

    for (const clusterId of clusterIds) {
      for (const feature of this.dependencies.clusterFeatures?.(clusterId) ?? []) features.add(feature);
    }

    return features as ReadonlySet<AiToolFeature>;
  }

  get(chatId: string): AiChatSnapshot | undefined {
    const chat = this.chats.get(chatId);

    return chat && !chat.background ? this.snapshot(chat) : undefined;
  }

  allowsChanges(chatId: string): boolean {
    return this.chats.get(chatId)?.allowChanges ?? false;
  }

  /**
   * The tools a chat is given: background work only the read tools it asked for, a chat of several
   * clusters tools that take the cluster, and every chat the tools of the optional views that are on.
   */
  toolsFor(chatId: string): readonly AiToolSpec[] | undefined {
    const chat = this.chats.get(chatId);

    return chat?.background?.tools ?? (chat ? this.toolsOf(chatId) : undefined);
  }

  async command(command: AiChatCommand): Promise<void> {
    const chat = this.chats.get(command.chatId);

    if (!chat || chat.background) {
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
      case "allow-spending":
        return this.allowSpending(chat, command.itemId);
      case "move":
        return this.move(chat, command.placement);
      case "clear":
        if (chat.running && this.refuseWhileRunning(chat, "start a new chat")) break;

        this.rejectApprovals(chat);
        chat.items = [];
        if (chat.titleSource === "message") this.setDefaultTitle(chat);
        chat.heldPrompt = undefined;
        chat.sessions.clear();
        chat.openAiHistory = [];
        this.dependencies.muse.close(chat.id);
        break;
      case "rename":
        this.rename(chat, command.title);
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

    this.stopAllGeneration++;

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
        if (chat.background) {
          chat.background.texts.push(event.text);
        } else {
          this.add(chat, { kind: "assistant", text: event.text });
        }
        break;
      case "usage":
        chat.run?.usage(event.usage, event);
        this.checkRunningSpend(chat);

        return;
      case "plan-usage":
        chat.run?.plan(event.windows);
        this.checkRunningSpend(chat);

        return;
      case "done":
        void this.endTurn(chat, event.error);

        return;
      // Tool calls show as they are run, by callTool.
      default:
        break;
    }

    this.publish(chat);
  }

  /** The end of a turn: its usage goes to the ledger, and a background run gives its result. */
  private async endTurn(chat: ChatRecord, error?: string) {
    const run = chat.run;
    const budgetStop = chat.budgetStop;

    let entry: AiLedgerEntry | undefined;

    chat.run = undefined;
    chat.budgetStop = undefined;
    chat.turn = undefined;
    this.rejectApprovals(chat);
    chat.running = false;

    if (run) {
      if (run.info.source === "muse" && this.dependencies.spending.kindOf("muse") === "subscription") {
        run.plan(
          await withTimeout(
            this.dependencies.musePlanUsage().catch(() => []),
            musePlanTimeoutMs,
            [],
          ),
        );
      }

      entry = run.finish(
        budgetStop
          ? { event: "stopped", note: budgetStop }
          : error
            ? { event: "failed", note: `failed: ${error.split("\n")[0].slice(0, 200)}` }
            : {},
      );
    }

    if (chat.background) {
      this.finishBackground(chat, budgetStop, error, entry);

      return;
    }

    if (budgetStop) {
      this.add(chat, { kind: "spend-limit", text: budgetStop, state: "pending" });
    } else if (error) {
      this.add(chat, { kind: "notice", tone: "error", text: error });
    }

    this.publish(chat);
  }

  /** What a run of a chat is, for the spend limiter. */
  private runInfo(chat: ChatRecord): AiRunInfo {
    const work: AiWork = chat.background ? "background" : "chat";

    return {
      source: chat.provider,
      model: chat.model,
      work,
      feature: chat.background?.request.feature ?? "chat",
      clusterId: chat.clusterId,
      clusterName: chat.clusterName,
      ...(chat.background ? {} : { chatId: chat.id }),
    };
  }

  /** Stops a turn that went past a limit, before its next model call. */
  private checkRunningSpend(chat: ChatRecord) {
    const decision = chat.run?.check(chat.allowedPastLimit);

    if (decision && !decision.allowed) {
      this.stopForBudget(chat, decision.reason ?? "The spending limit is reached.");

      return;
    }

    const maxTokens = chat.background?.request.maxTokens;

    if (chat.run && maxTokens !== undefined && countedTokens(chat.run.tokens) > maxTokens) {
      this.stopForBudget(chat, `The run used more than the ${maxTokens} tokens it may use.`);
    }
  }

  private stopForBudget(chat: ChatRecord, reason: string) {
    if (chat.budgetStop || !chat.running) {
      return;
    }

    chat.budgetStop = reason;

    // A change being applied finishes first; the turn stops when it has.
    if (chat.changesInFlight === 0) {
      this.stop(chat);
    }
  }

  private allowSpending(chat: ChatRecord, itemId: string) {
    const item = chat.items.find((each) => each.id === itemId);

    if (item?.kind !== "spend-limit" || item.state !== "pending") {
      return;
    }

    chat.allowedPastLimit = true;
    this.update(chat, itemId, { state: "allowed" });
    this.dependencies.spending.allowPastLimit(this.runInfo(chat), item.text);

    const prompt = chat.heldPrompt;

    chat.heldPrompt = undefined;

    if (prompt && !chat.running) {
      void this.startTurn(chat, prompt);
    } else {
      this.publish(chat);
    }
  }

  /**
   * Runs one turn of background work, such as the check model's: the model answers a prompt with
   * the read tools it asked for, on the cluster of the request, metered and limited as background
   * work. It does not start when the limiter says its estimate would go past a limit, and stops
   * when it goes past one. No view shows it.
   */
  async runBackground(request: AiBackgroundRunRequest): Promise<AiBackgroundRunResult> {
    const { spending } = this.dependencies;
    const stopGeneration = this.stopAllGeneration;

    await spending.ready();

    if (stopGeneration !== this.stopAllGeneration) {
      return { ok: false, reason: "stopped", message: "Stopped." };
    }

    const info: AiRunInfo = {
      source: request.provider,
      model: request.model,
      work: "background",
      feature: request.feature,
      clusterId: request.clusterId,
      clusterName: request.clusterName,
    };

    if (request.provider === "openai" && !isOpenAiConfigured(this.dependencies.preferences())) {
      return { ok: false, reason: "error", message: "No OpenAI-compatible server is set up." };
    }

    // Decided and started in one step: the run holds its share of the limits from here on.
    const { decision, run } = spending.admit(info, {
      estimate: { ...request.estimate, cacheRead: 0, cacheWrite: 0 },
      timeoutMs: request.timeoutMs ?? defaultBackgroundTimeoutMs,
    });

    if (!run) {
      const message = decision.reason ?? "The spending limit for background work is reached.";

      spending.logEvent(info, "skipped", message);

      return { ok: false, reason: "budget", message };
    }

    const wanted = new Set(request.tools ?? []);
    const chat: ChatRecord = {
      id: randomUUID(),
      clusterId: request.clusterId,
      clusterName: request.clusterName,
      title: defaultChatTitle,
      titleSource: "default",
      placement: "bottom",
      provider: request.provider,
      model: request.model,
      effort: request.effort ?? "",
      allowChanges: false,
      running: false,
      items: [],
      seq: 0,
      sessions: new Map(),
      openAiHistory: [],
      approvals: new Map(),
      changesInFlight: 0,
      allowedPastLimit: false,
      warned: false,
      ...(request.multiview ? { multiview: request.multiview } : {}),
      skills: [],
      run,
      background: {
        request,
        tools: aiTools.filter(
          (tool) =>
            tool.access === "read" &&
            wanted.has(tool.name) &&
            isAiToolOffered(tool, this.toolFeatures({ clusterId: request.clusterId })),
        ),
        toolCalls: 0,
        texts: [],
      },
    };
    const background = chat.background as BackgroundWork;

    this.chats.set(chat.id, chat);

    return new Promise<AiBackgroundRunResult>((resolve) => {
      background.resolve = resolve;
      background.timer = setTimeout(() => {
        background.timedOut = true;
        this.stop(chat);
      }, request.timeoutMs ?? defaultBackgroundTimeoutMs);
      void this.startTurn(chat, request.prompt);
    });
  }

  private finishBackground(
    chat: ChatRecord,
    stopReason: string | undefined,
    error: string | undefined,
    entry: AiLedgerEntry | undefined,
  ) {
    const background = chat.background as BackgroundWork;
    const text = background.texts.join("\n\n").trim();

    clearTimeout(background.timer);
    this.chats.delete(chat.id);
    this.dependencies.muse.close(chat.id);
    this.reportRunning();

    const used = entry ? { entry } : {};

    if (stopReason) {
      background.resolve?.({ ok: false, reason: "budget", message: stopReason, ...(text ? { text } : {}), ...used });
    } else if (background.timedOut) {
      background.resolve?.({
        ok: false,
        reason: "stopped",
        message: "The run took too long and was stopped.",
        ...used,
      });
    } else if (error) {
      background.resolve?.({
        ok: false,
        reason: error === "Stopped." ? "stopped" : "error",
        message: error,
        ...used,
      });
    } else {
      background.resolve?.({ ok: true, text, ...(entry ? { entry } : {}) });
    }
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

    if (!isAiToolOffered(tool, this.toolFeatures(chat))) {
      return {
        ok: false,
        text:
          tool.feature === "gpus"
            ? `${name} is not available: the cluster has no GPU nodes.`
            : `${name} is not available: the user has turned its view off.`,
      };
    }

    if (tool.access === "change" && !chat.allowChanges) {
      return { ok: false, text: 'Changes are not allowed in this chat: the user has to tick "Allow changes".' };
    }

    if (chat.turn?.abort.signal.aborted) {
      return { ok: false, text: "Stopped by the user." };
    }

    if (!chat.turn) {
      return { ok: false, text: "No turn of this chat is running." };
    }

    if (chat.budgetStop) {
      return { ok: false, text: `Stopped by the spending limit: ${chat.budgetStop}` };
    }

    if (chat.background) {
      return this.callBackgroundTool(chat, chat.background, name, args);
    }

    if (chat.clusters && tool.access === "navigate") {
      return { ok: false, text: `${name} drives a cluster's own view, which a chat of several clusters does not.` };
    }

    const itemId = this.add(chat, { kind: "tool", name, args, status: "running" });

    this.publish(chat);

    const isChange = tool.access === "change";

    if (isChange) chat.changesInFlight++;

    let result: AiToolResult;

    try {
      result = await this.runTool(chat, name, args);
    } finally {
      if (isChange) chat.changesInFlight--;
    }

    this.update(chat, itemId, { status: result.ok ? "done" : "failed", output: result.text });
    this.publish(chat);

    // The limit was reached while the change was applied: the turn stops now that it is done.
    if (chat.budgetStop && chat.changesInFlight === 0) {
      this.stop(chat);
    }

    return result;
  }

  private async callBackgroundTool(chat: ChatRecord, background: BackgroundWork, name: string, args: unknown) {
    if (!background.tools.some((tool) => tool.name === name)) {
      return { ok: false, text: `The tool ${name} is not offered here.` };
    }

    const maxToolCalls = background.request.maxToolCalls ?? 0;

    if (background.toolCalls >= maxToolCalls) {
      return {
        ok: false,
        text: `No more tool calls: this run may make ${maxToolCalls}. Answer with what you have.`,
      };
    }

    background.toolCalls++;

    return this.runTool(chat, name, args);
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
  }): Promise<{ approved: boolean; asked: boolean; decidedAt?: string; stopped?: boolean }> {
    const chat = this.chats.get(chatId);

    if (!chat || !chat.allowChanges) {
      return { approved: false, asked: false };
    }

    // The call is gone when its turn was stopped or the cluster frame took too long: nobody waits for the change then.
    const pending = this.pendingToolCalls.get(callId);

    if (!pending || pending.chatId !== chatId || pending.signal.aborted) {
      return { approved: false, asked: false, stopped: true };
    }

    if (!force && !this.dependencies.preferences().askBeforeEachChange) {
      pending.approved = true;

      return { approved: true, asked: false, decidedAt: new Date().toISOString() };
    }

    clearTimeout(pending.timer);

    const approved = await this.requestApproval(chat, description, details);
    const decidedAt = new Date().toISOString();

    if (pending.signal.aborted) {
      return { approved: false, asked: true, stopped: true };
    }

    if (this.pendingToolCalls.get(callId) === pending) {
      pending.approved = approved;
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

    if (name === listClustersTool.name) {
      const clusters = chat.clusters ?? [{ id: chat.clusterId, name: chat.clusterName }];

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
        resolve({ ok: false, text: `The cluster "${target.name}" did not answer the tool call in time.` });
      }, toolCallTimeoutMs);

      this.pendingToolCalls.set(callId, {
        resolve,
        timer,
        chatId: chat.id,
        signal: chat.turn?.abort.signal ?? new AbortController().signal,
        approved: false,
      });
      this.dependencies.sendToolCall({
        callId,
        chatId: chat.id,
        clusterId: target.id,
        name,
        args: target.args,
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
  private toolCluster(
    chat: ChatRecord,
    name: string,
    args: unknown,
  ): { id: string; name: string; args: unknown } | { error: string } {
    // A chat of several clusters runs each call in the frame of the cluster it names, and only there.
    if (chat.clusters) {
      const target = resolveToolCluster(chat.clusters, args);

      return "error" in target
        ? target
        : {
            id: target.clusterId,
            name: chat.clusters.find(({ id }) => id === target.clusterId)?.name ?? target.clusterId,
            args: target.args,
          };
    }

    const wanted =
      name === "survey_cluster" && typeof args === "object" && args !== null
        ? (args as Record<string, unknown>).cluster
        : undefined;

    if (typeof wanted !== "string" || !wanted || wanted === chat.clusterName || wanted === chat.clusterId) {
      return { id: chat.clusterId, name: chat.clusterName, args };
    }

    const cluster = chat.multiview?.clusters.find((candidate) => candidate.name === wanted || candidate.id === wanted);

    return (
      (cluster && { ...cluster, args }) ?? {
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
    if (chat.background?.request.systemPrompt) {
      return chat.background.request.systemPrompt;
    }

    const custom = this.dependencies.preferences().systemPrompt.trim();
    const where = chat.fleet
      ? `This chat covers the clusters connected in Freelens: ${chat.clusters?.map(({ name }) => `"${name}"`).join(", ")}. Every tool takes the cluster it reads as \`cluster\`; each cluster is reached with its own connection and permissions. Name the cluster of everything you report.`
      : chat.clusters
        ? `This chat covers the clusters of the multiview "${chat.clusterName}": ${chat.clusters.map(({ name }) => `"${name}"`).join(", ")}. Every tool takes the cluster it reads or changes as \`cluster\`; each cluster is reached with its own connection and permissions. Name the cluster of everything you report.`
        : chat.multiview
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

    if (chat.titleSource === "default" && !chat.items.some((item) => item.kind === "user")) {
      chat.title = titleFromMessage(text) || chat.title;
      chat.titleSource = "message";
    }

    this.add(chat, { kind: "user", text });
    this.publish(chat);
    await this.startTurn(chat, text);
  }

  /** Starts a turn when the spend limiter lets it: a chat over its limit waits for the user's say. */
  private async startTurn(chat: ChatRecord, text: string) {
    const { spending } = this.dependencies;

    const turn: ChatTurn = { abort: new AbortController(), started: false };
    // What the turn's backend reports; a turn that was stopped and ended reports nothing more.
    const onEvent = (event: AiCliEvent) => {
      if (chat.turn === turn) this.applyCliEvent(chat.id, event);
    };
    const stopped = () => turn.abort.signal.aborted;

    chat.running = true;
    chat.turn = turn;
    this.publish(chat);

    if (!chat.background) {
      await spending.ready();

      if (stopped()) return;

      const info = this.runInfo(chat);
      const decision = spending.decide(info, { allowedPastLimit: chat.allowedPastLimit });

      if (!decision.allowed) {
        chat.running = false;
        chat.turn = undefined;
        chat.heldPrompt = text;
        spending.logEvent(info, "skipped", decision.reason ?? "The spending limit for chats is reached.");
        this.add(chat, {
          kind: "spend-limit",
          text: decision.reason ?? "The spending limit for chats is reached.",
          state: "pending",
        });
        this.publish(chat);

        return;
      }

      if (decision.level === "warn" && !chat.warned) {
        chat.warned = true;
        this.add(chat, { kind: "notice", tone: "info", text: `AI spending: ${decision.reason}` });
        this.publish(chat);
      }
    }

    if (chat.provider === "muse" && spending.kindOf("muse") === "subscription") {
      spending.observePlan(
        "muse",
        await withTimeout(
          this.dependencies.musePlanUsage().catch(() => []),
          musePlanTimeoutMs,
          [],
        ),
      );
    }

    if (stopped()) return;

    chat.run ??= spending.start(this.runInfo(chat));

    if (chat.provider === "openai") {
      turn.started = true;

      return this.sendToOpenAi(chat, text, turn, onEvent);
    }

    let command: string | undefined;

    try {
      command = await this.dependencies.resolveCommand(chat.provider);
    } catch (error) {
      onEvent({ kind: "done", error: error instanceof Error ? error.message : String(error) });

      return;
    }

    if (stopped()) return;

    if (!command) {
      onEvent({
        kind: "done",
        error: `Freelens could not find the ${chat.provider} command. Install it, or set its path in Preferences → AI.`,
      });

      return;
    }

    try {
      const mcpUrl = await this.dependencies.mcpUrlFor(chat.id);

      if (stopped()) return;

      const systemPrompt = await this.systemPrompt(chat);

      if (stopped()) return;

      const cliTurn = {
        chatId: chat.id,
        command,
        prompt: text,
        model: chat.model,
        effort: chat.effort,
        systemPrompt,
        mcpUrl,
        mcpToken: this.dependencies.mcpToken(),
        ...(chat.background ? { ephemeral: true, maxBudgetUsd: chat.run?.reservedUsd } : {}),
      };

      // From here the CLI ends the turn, and a stop reaches it through the turn's signal.
      turn.started = true;

      if (chat.provider === "muse") {
        await this.dependencies.muse.prompt(cliTurn, onEvent, turn.abort.signal);
      } else {
        this.dependencies.cliTurns.start(
          { ...cliTurn, provider: chat.provider, resumeSessionId: chat.sessions.get(chat.provider) },
          onEvent,
          turn.abort.signal,
        );
      }
    } catch (error) {
      // Without this the chat would stay "running" for good, with nothing said.
      onEvent({ kind: "done", error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async sendToOpenAi(chat: ChatRecord, text: string, turn: ChatTurn, onEvent: (event: AiCliEvent) => void) {
    const { signal } = turn.abort;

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
          post: (body) => this.dependencies.postOpenAi(chat.clusters?.[0]?.id ?? chat.clusterId, body, signal),
          execute: (name, args) => this.callTool(chat.id, name, args),
          tools: () => chat.background?.tools ?? this.toolsOf(chat.id),
          onText: (answer) => onEvent({ kind: "text", text: answer }),
          onUsage: (usage) => onEvent({ kind: "usage", usage, final: false }),
          isStopped: () => signal.aborted || chat.budgetStop !== undefined,
        },
      );
      onEvent(signal.aborted ? { kind: "done", error: "Stopped." } : { kind: "done" });
    } catch (error) {
      onEvent({
        kind: "done",
        error: signal.aborted ? "Stopped." : error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Ends the turn that runs: its approvals are rejected, its tool calls not yet approved are
   * given up, and its backend is told through the turn's signal. A change already approved is
   * being made and finishes.
   */
  private stop(chat: ChatRecord) {
    const turn = chat.turn;

    this.rejectApprovals(chat);

    if (!turn || turn.abort.signal.aborted) {
      return;
    }

    turn.abort.abort();
    this.abandonToolCalls(chat);

    // Nothing runs the turn yet to see the signal: it ends here, and what it was starting stops when it notices.
    if (!turn.started) {
      // It used nothing: the run is not recorded, and what it held back is released.
      chat.run?.cancel();
      chat.run = undefined;
      this.applyCliEvent(chat.id, { kind: "done", error: "Stopped." });
    }
  }

  private abandonToolCalls(chat: ChatRecord) {
    for (const [callId, pending] of [...this.pendingToolCalls]) {
      if (pending.chatId === chat.id && !pending.approved) {
        clearTimeout(pending.timer);
        this.pendingToolCalls.delete(callId);
        pending.resolve({ ok: false, text: "Stopped by the user." });
      }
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

    // What the turn used up to now is in the ledger, though its tool is stopped and will not end it properly.
    chat.run?.finish({ note: "chat closed" });
    chat.run = undefined;

    if (chat.placement === "window") {
      this.dependencies.closeWindow(chat.id);
    }

    this.chats.delete(chat.id);

    if (chat.background) {
      clearTimeout(chat.background.timer);
      chat.background.resolve?.({ ok: false, reason: "stopped", message: "Freelens is closing." });
    } else {
      this.dependencies.sendClosed(chat.id);
    }
    this.reportRunning();
  }

  private windowTitle(chat: ChatRecord) {
    return `${chat.title} — ${chat.clusterName}`;
  }

  /** The first free default name among the chats open on the cluster. */
  private newTitle(clusterId: string, except?: ChatRecord) {
    const taken = [...this.chats.values()]
      .filter((chat) => chat !== except && !chat.background && chat.clusterId === clusterId)
      .map((chat) => chat.title);

    return newChatTitle(taken);
  }

  private setDefaultTitle(chat: ChatRecord) {
    chat.title = this.newTitle(chat.clusterId, chat);
    chat.titleSource = "default";
  }

  private rename(chat: ChatRecord, title: string) {
    const name = cleanChatTitle(title);

    if (!name) {
      this.setDefaultTitle(chat);
    } else {
      chat.title = name;
      chat.titleSource = "user";
    }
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
      title: chat.title,
      ...(chat.clusters ? { clusters: chat.clusters } : {}),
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
