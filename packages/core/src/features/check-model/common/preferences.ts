/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isAiProviderId } from "../../ai-chat/common/providers";

import type { AiProviderId } from "../../ai-chat/common/providers";

/**
 * The AI check model: a model, cheap enough to run on a schedule, that reads the cluster's checks
 * and Warning Events as themes and writes a digest and suggested fixes. It runs only while
 * Freelens is connected to a cluster, and only on the clusters it is turned on for.
 */
export interface AiCheckModelPreferences {
  readonly provider: AiProviderId;
  /** Empty for the backend's default */
  readonly model: string;
  readonly effort: string;
  /** The clusters it is on for, by id: off for every cluster until the user turns it on. */
  readonly clusters: Readonly<Record<string, boolean>>;
  /** How often it runs while nothing changes, in minutes; it also runs when the themes change. */
  readonly intervalMinutes: number;
  /** The most themes it analyses in one run, and in a day */
  readonly themesPerRun: number;
  readonly themesPerDay: number;
  /** The most tokens it may use in one run, and in a day */
  readonly tokensPerRun: number;
  readonly tokensPerDay: number;
  /** The most tool calls a run may make to read the cluster */
  readonly toolCallsPerRun: number;
}

export const defaultAiCheckModelPreferences: AiCheckModelPreferences = {
  provider: "claude",
  model: "",
  effort: "",
  clusters: {},
  intervalMinutes: 60,
  themesPerRun: 8,
  themesPerDay: 60,
  tokensPerRun: 40_000,
  tokensPerDay: 400_000,
  toolCallsPerRun: 4,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readCount = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function readAiCheckModelPreferences(value: unknown): AiCheckModelPreferences {
  if (!isRecord(value)) {
    return defaultAiCheckModelPreferences;
  }

  const defaults = defaultAiCheckModelPreferences;

  return {
    provider: isAiProviderId(value.provider) ? value.provider : defaults.provider,
    model: typeof value.model === "string" ? value.model.trim() : "",
    effort: typeof value.effort === "string" ? value.effort.trim() : "",
    clusters: isRecord(value.clusters)
      ? Object.fromEntries(
          Object.entries(value.clusters).filter((entry): entry is [string, boolean] => entry[1] === true),
        )
      : {},
    intervalMinutes: readCount(value.intervalMinutes, defaults.intervalMinutes, 10, 24 * 60),
    themesPerRun: readCount(value.themesPerRun, defaults.themesPerRun, 1, 50),
    themesPerDay: readCount(value.themesPerDay, defaults.themesPerDay, 1, 1000),
    tokensPerRun: readCount(value.tokensPerRun, defaults.tokensPerRun, 2000, 1_000_000),
    tokensPerDay: readCount(value.tokensPerDay, defaults.tokensPerDay, 2000, 50_000_000),
    toolCallsPerRun: readCount(value.toolCallsPerRun, defaults.toolCallsPerRun, 0, 20),
  };
}

/** Words in the names of the small, cheap models of each vendor, to suggest one. */
const cheapModelPattern = /haiku|luna|mini|nano|flash|small|lite/i;

/** A cheap model among those a source offers, to suggest for the check model. */
export const suggestCheapModel = (models: readonly { id: string; name: string }[]) =>
  models.find((model) => cheapModelPattern.test(model.id) || cheapModelPattern.test(model.name));
