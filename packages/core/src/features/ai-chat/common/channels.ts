/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { AiChatStateMessage } from "./chat-delta";
import type { AiChangeDetails, AiChatSettings, AiChatSnapshot } from "./chat-state";
import type { AiDiscovery } from "./discovery";
import type { AiChatPlacement } from "./preferences";

export interface AiToolResult {
  readonly ok: boolean;
  /** What the model reads: the data, or what went wrong. */
  readonly text: string;
}

// The chats live in the main process (the chat host). The views, in a cluster frame's dock or right
// panel or in a window of their own, show copies of them and send the user's actions back.

/** A cluster a chat of several clusters may use, named as the user knows it. */
export interface AiChatCluster {
  readonly id: string;
  readonly name: string;
}

export interface CreateAiChat {
  /** The cluster of the chat; for a chat of several clusters, an id of the chat's own, such as its multiview's. */
  readonly clusterId: string;
  /** The cluster's name, or the multiview's. */
  readonly clusterName: string;
  /**
   * The clusters of a chat opened from a Combined multiview: every tool then takes a `cluster`
   * argument, one of these, and runs in that cluster's frame.
   */
  readonly clusters?: readonly AiChatCluster[];
  /**
   * `clusters` are the candidates of a chat about all of them, opened in the place of `clusterId`
   * rather than in a window of its own: only those with a view open are kept, since only they can be read.
   */
  readonly fleet?: boolean;
  /** Where to show it; the user's last placement when undefined. */
  readonly placement?: AiChatPlacement;
}

export const createAiChatChannel = getRequestChannel<CreateAiChat, AiChatSnapshot>("ai-chat-create");

/** The chats of one cluster, or of all clusters. */
export const listAiChatsChannel = getRequestChannel<{ readonly clusterId?: string }, AiChatSnapshot[]>("ai-chat-list");

export type AiChatCommand =
  | { readonly type: "send"; readonly chatId: string; readonly text: string }
  | { readonly type: "stop"; readonly chatId: string }
  | { readonly type: "settings"; readonly chatId: string; readonly settings: Partial<AiChatSettings> }
  | { readonly type: "allow-changes"; readonly chatId: string; readonly allowChanges: boolean }
  | { readonly type: "approval"; readonly chatId: string; readonly itemId: string; readonly approved: boolean }
  | { readonly type: "move"; readonly chatId: string; readonly placement: AiChatPlacement }
  | { readonly type: "clear"; readonly chatId: string }
  /** Names the chat; an empty title gives it a default name again. */
  | { readonly type: "rename"; readonly chatId: string; readonly title: string }
  /** Lets the chat go on past its spending limit, and sends the message the limit stopped. */
  | { readonly type: "allow-spending"; readonly chatId: string; readonly itemId: string }
  | { readonly type: "close"; readonly chatId: string };

export const aiChatCommandChannel = getRequestChannel<AiChatCommand, void>("ai-chat-command");

/** One chat, as it is now: what a view asks for when it missed a change. */
export const getAiChatChannel = getRequestChannel<{ readonly chatId: string }, AiChatSnapshot | undefined>(
  "ai-chat-get",
);

/** A chat is new, or changed: the whole chat the first time, then what changed in it. */
export const aiChatStateChannel = getMessageChannel<AiChatStateMessage>("ai-chat-state");

/** A chat was closed. */
/** How many turns run in all chats; sent whenever the number changes. */
export const aiRunningChatsChannel = getMessageChannel<{ readonly count: number }>("ai-chat-running");

export const getAiRunningChatsChannel = getRequestChannel<void, number>("ai-chat-get-running");

/** Stops every running turn in every chat; answers with how many it stopped. */
export const stopAllAiChatsChannel = getRequestChannel<void, number>("ai-chat-stop-all");

export const aiChatClosedChannel = getMessageChannel<{ readonly chatId: string }>("ai-chat-closed");

/**
 * A tool call, for the cluster frame of the chat's cluster to run: the tools read that cluster and
 * drive that frame. The chat host has already checked "Allow changes"; a change asks for approval itself.
 */
export const aiToolCallChannel = getMessageChannel<{
  readonly callId: string;
  readonly chatId: string;
  readonly clusterId: string;
  readonly name: string;
  readonly args: unknown;
  readonly allowChanges: boolean;
  /** The chat's backend and model, which the records of its changes name. */
  readonly provider: string;
  readonly model: string;
}>("ai-chat-tool-call");

/**
 * A change tool asks the user to approve its change, after its dry run, with what the dry run said.
 * The host asks in the chat when the preferences say to ask for each change, or when `force` says
 * the user has to decide (someone else holds a lock on the object).
 */
export const aiChangeApprovalChannel = getRequestChannel<
  {
    readonly callId: string;
    readonly chatId: string;
    readonly description: string;
    readonly details: AiChangeDetails;
    readonly force: boolean;
  },
  {
    readonly approved: boolean;
    readonly asked: boolean;
    readonly decidedAt?: string;
    /** The turn was stopped, or the call is gone: nothing may be changed for it. */
    readonly stopped?: boolean;
  }
>("ai-chat-change-approval");

export const aiToolResultChannel = getRequestChannel<{ readonly callId: string; readonly result: AiToolResult }, void>(
  "ai-chat-tool-result",
);

/** What the CLIs installed on this computer offer, discovered when Freelens starts. */
export const getAiDiscoveryChannel = getRequestChannel<void, AiDiscovery>("ai-chat-get-discovery");

export const refreshAiDiscoveryChannel = getRequestChannel<void, AiDiscovery>("ai-chat-refresh-discovery");

export const aiDiscoveryChangedChannel = getMessageChannel<AiDiscovery>("ai-chat-discovery-changed");

/** What ssh asks while connecting to the host the CLIs run on, for a window to ask the user. */
export interface AiSshPrompt {
  readonly id: string;
  /** A secret is not shown as typed; a confirmation is answered yes or no. */
  readonly kind: "secret" | "confirm" | "text";
  readonly text: string;
  readonly host: string;
}

export const aiSshPromptChannel = getMessageChannel<AiSshPrompt>("ai-chat-ssh-prompt");

/** The user's answer to a prompt of ssh; no answer cancels it. */
export const aiSshPromptAnswerChannel = getMessageChannel<{ readonly id: string; readonly answer?: string }>(
  "ai-chat-ssh-prompt-answer",
);

/** A prompt was answered in one window: the others close theirs. */
export const aiSshPromptSettledChannel = getMessageChannel<{ readonly id: string }>("ai-chat-ssh-prompt-settled");
