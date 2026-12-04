/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiProviderIds } from "../../ai-chat/common/providers";
import { isModelPrice } from "./prices";
import { isAiSourceKind } from "./sources";

import type { AiModelPrice } from "./prices";
import type { AiSourceId, AiSourceKind } from "./sources";

/** The limits of one kind of source: one for background work, one for chats; null is no limit. */
export interface AiWorkLimits {
  readonly background: number | null;
  readonly chats: number | null;
}

export interface AiSourceSettings {
  /** The user's choice of kind; the detected one when undefined. */
  readonly kind?: AiSourceKind;
  /**
   * A cap in tokens for background work, where money or the plan's share cannot be measured: per
   * month for a pay-per-use source without a price, per five hours for a subscription that does not
   * report its usage.
   */
  readonly tokenCap?: number;
}

/**
 * One global setting for what Freelens may spend on AI models, by kind of source:
 * - pay per use: US dollars a month, the month starting on `resetDay`, and optionally overall;
 * - subscription: the percentage of each usage window of the plan that Freelens may use;
 * - local: tokens an hour.
 */
export interface AiSpendingPreferences {
  /** The day of the month a pay-per-use month starts, as the provider bills it. */
  readonly resetDay: number;
  readonly payPerUse: AiWorkLimits & { readonly overall: number | null };
  readonly subscription: AiWorkLimits;
  readonly local: AiWorkLimits;
  readonly sources: Readonly<Partial<Record<AiSourceId, AiSourceSettings>>>;
  /** Prices the user set, by model, over the built-in ones. */
  readonly prices: Readonly<Record<string, AiModelPrice>>;
}

/** The cap per five hours for a subscription that does not report how much of its plan is used. */
export const defaultSubscriptionTokenCap = 1_000_000;

export const defaultAiSpendingPreferences: AiSpendingPreferences = {
  resetDay: 1,
  payPerUse: { background: 10, chats: null, overall: null },
  subscription: { background: 20, chats: null },
  local: { background: null, chats: null },
  sources: {},
  prices: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readLimit = (value: unknown, fallback: number | null, max = Number.MAX_SAFE_INTEGER): number | null => {
  if (value === null) {
    return null;
  }

  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, max) : fallback;
};

const readLimits = (value: unknown, defaults: AiWorkLimits, max?: number): AiWorkLimits => {
  const stored = isRecord(value) ? value : {};

  return {
    background: readLimit(stored.background, defaults.background, max),
    chats: readLimit(stored.chats, defaults.chats, max),
  };
};

const readSources = (value: unknown): AiSpendingPreferences["sources"] => {
  const stored = isRecord(value) ? value : {};

  return Object.fromEntries(
    aiProviderIds.flatMap((id) => {
      const source = stored[id];

      if (!isRecord(source)) {
        return [];
      }

      const settings: AiSourceSettings = {
        ...(isAiSourceKind(source.kind) ? { kind: source.kind } : {}),
        ...(typeof source.tokenCap === "number" && source.tokenCap > 0
          ? { tokenCap: Math.round(source.tokenCap) }
          : {}),
      };

      return Object.keys(settings).length ? [[id, settings]] : [];
    }),
  );
};

/** The stored spending settings, with anything missing or malformed replaced by its default. */
export function readAiSpendingPreferences(value: unknown): AiSpendingPreferences {
  if (!isRecord(value)) {
    return defaultAiSpendingPreferences;
  }

  const defaults = defaultAiSpendingPreferences;
  const payPerUse = isRecord(value.payPerUse) ? value.payPerUse : {};
  const resetDay = typeof value.resetDay === "number" ? Math.round(value.resetDay) : defaults.resetDay;

  return {
    resetDay: resetDay >= 1 && resetDay <= 28 ? resetDay : defaults.resetDay,
    payPerUse: {
      ...readLimits(payPerUse, defaults.payPerUse),
      overall: readLimit(payPerUse.overall, defaults.payPerUse.overall),
    },
    subscription: readLimits(value.subscription, defaults.subscription, 100),
    local: readLimits(value.local, defaults.local),
    sources: readSources(value.sources),
    prices: isRecord(value.prices)
      ? Object.fromEntries(
          Object.entries(value.prices).filter(
            (entry): entry is [string, AiModelPrice] => entry[0].trim() !== "" && isModelPrice(entry[1]),
          ),
        )
      : {},
  };
}
