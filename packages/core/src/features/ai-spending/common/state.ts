/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannel, getRequestChannel } from "@freelensapp/messaging";

import type { AiChatMultiview } from "../../ai-chat/common/chat-state";
import type { AiFeature, AiLedgerEntry, AiMeter } from "./accounting";
import type { AiBillingHint, AiSourceId, AiSourceKind } from "./sources";

/** A model source as the spending settings list it. */
export interface AiSourceState {
  readonly id: AiSourceId;
  readonly label: string;
  /** The kind its spending is limited as: the user's choice, or the detected one. */
  readonly kind: AiSourceKind;
  readonly detected?: AiBillingHint;
  readonly overridden: boolean;
  /** Installed and signed in, or set up */
  readonly available: boolean;
  /** Whether the tool reports how much of its plan is used, so that a share of it can be measured */
  readonly reportsPlanUsage: boolean;
}

export interface AiSpendingState {
  readonly sources: readonly AiSourceState[];
  /** Every limit of every source, for chats and background work */
  readonly meters: readonly AiMeter[];
  /** The latest entries of the ledger, newest first */
  readonly recent: readonly AiLedgerEntry[];
  readonly periodStart: number;
  readonly periodEnd: number;
}

export const emptyAiSpendingState: AiSpendingState = {
  sources: [],
  meters: [],
  recent: [],
  periodStart: 0,
  periodEnd: 0,
};

export const getAiSpendingStateChannel = getRequestChannel<void, AiSpendingState>("ai-spending-get-state");

/** The spending changed: after each model run, and when the settings or the sources change. */
export const aiSpendingStateChannel = getMessageChannel<AiSpendingState>("ai-spending-state");

/** A limit crossed 50%, 80% or 100%, for the main window to tell the user. */
export const aiSpendingNoticeChannel = getMessageChannel<{ readonly text: string; readonly level: "info" | "error" }>(
  "ai-spending-notice",
);

/** Asks the user for a file and writes the whole ledger there as CSV; the file, or nothing when cancelled. */
export const exportAiLedgerChannel = getRequestChannel<void, { readonly file?: string; readonly count: number }>(
  "ai-spending-export-ledger",
);

/**
 * One model run of background work, for a feature that is not a chat: the check model, suggested
 * fixes, "Suggest checks", skill generation. It goes through the chat host like every model call,
 * so the spend limiter meters it and stops it first, before chats.
 */
export interface AiBackgroundRunRequest {
  readonly feature: Exclude<AiFeature, "chat">;
  readonly clusterId: string;
  readonly clusterName: string;
  readonly provider: AiSourceId;
  /** Empty for the backend's default */
  readonly model: string;
  readonly effort?: string;
  /** The instructions; the chat's own, with the skills that apply, when undefined. */
  readonly systemPrompt?: string;
  readonly prompt: string;
  /** The multiview the work is for: its skills apply, and its clusters can be surveyed. */
  readonly multiview?: AiChatMultiview;
  /**
   * Read-only tools of the chat the model may call on the cluster (`list_resources`,
   * `get_resource`, ...), none when empty. Tools that change or navigate are never given.
   */
  readonly tools?: readonly string[];
  /** The most tool calls of the run; the run is stopped at the next one. */
  readonly maxToolCalls?: number;
  /** What the run is expected to use, in tokens: it does not start when that would go past a limit. */
  readonly estimate: { readonly input: number; readonly output: number };
  /** The run is stopped after this long; 5 minutes by default. */
  readonly timeoutMs?: number;
  /** The run is stopped once it has used this many tokens, counted as the caps are: the estimate is not trusted. */
  readonly maxTokens?: number;
}

export type AiBackgroundRunResult =
  | { readonly ok: true; readonly text: string; readonly entry?: AiLedgerEntry }
  | {
      /** `budget`: a limit did not let it start or stopped it; `error`: the model or the tool failed */
      readonly ok: false;
      readonly reason: "budget" | "error" | "stopped";
      readonly message: string;
      readonly text?: string;
      /** What the run used, when it got as far as being metered */
      readonly entry?: AiLedgerEntry;
    };

export const aiBackgroundRunChannel = getRequestChannel<AiBackgroundRunRequest, AiBackgroundRunResult>(
  "ai-background-run",
);
