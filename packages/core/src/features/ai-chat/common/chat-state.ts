/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { AiChatPlacement } from "./preferences";
import type { AiProviderId } from "./providers";

export type AiChatItem =
  | { readonly kind: "user"; readonly id: string; readonly text: string }
  | { readonly kind: "assistant"; readonly id: string; readonly text: string }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly name: string;
      readonly args: unknown;
      readonly status: "running" | "done" | "failed";
      readonly output?: string;
    }
  | {
      readonly kind: "approval";
      readonly id: string;
      readonly description: string;
      readonly state: "pending" | "approved" | "rejected";
      /** What the change's dry run said, and its diff. */
      readonly details?: AiChangeDetails;
    }
  | { readonly kind: "notice"; readonly id: string; readonly text: string; readonly tone: "error" | "info" }
  /** The spend limiter stopped the chat: the user may let it go on, which is logged. */
  | {
      readonly kind: "spend-limit";
      readonly id: string;
      readonly text: string;
      readonly state: "pending" | "allowed";
    };

/** What the approval of a change shows: the dry run's verdict, the diff, and who holds a lock on it. */
export interface AiChangeDetails {
  readonly dryRun: { readonly result: "allowed" | "denied" | "unavailable" | "skipped"; readonly message?: string };
  readonly dryRunText: string;
  readonly diff?: string;
  readonly locks?: readonly string[];
  readonly conflict?: string;
}

/** An item to add: the id is made up when it is not given. */
export type NewAiChatItem = AiChatItem extends infer Item
  ? Item extends AiChatItem
    ? Omit<Item, "id"> & { id?: string }
    : never
  : never;

/** The multiview a chat was opened in, with its clusters, which the chat's skills and survey cover. */
export interface AiChatMultiview {
  readonly id: string;
  readonly name: string;
  readonly clusterIds: readonly string[];
  readonly clusters: readonly { readonly id: string; readonly name: string }[];
}

export interface AiChatSettings {
  readonly provider: AiProviderId;
  readonly model: string;
  readonly effort: string;
}

/** A chat as its views see it. The main process holds the chat; every view shows a copy of this. */
export interface AiChatSnapshot extends AiChatSettings {
  readonly id: string;
  /** The cluster the chat reads and drives. */
  readonly clusterId: string;
  readonly clusterName: string;
  /** The clusters of a chat opened from a Combined multiview, whose tools pick one of them. */
  readonly clusters?: readonly { readonly id: string; readonly name: string }[];
  /** The name the chat shows in its tab, panel and window; the user may rename it. */
  readonly title: string;
  readonly placement: AiChatPlacement;
  /** The "Allow changes" checkbox: off for every new chat. */
  readonly allowChanges: boolean;
  readonly running: boolean;
  readonly items: readonly AiChatItem[];
  /** The multiview the chat was opened in, by name: its skills apply too. */
  readonly multiview?: string;
  /** The names of the user's own skills (not the built-in ones) the chat's instructions list. */
  readonly skills?: readonly string[];
  /**
   * How many changes the chat has been through: every change the host publishes is a delta that
   * brings a view from `seq - 1` to `seq` (see `chat-delta.ts`).
   */
  readonly seq: number;
}
