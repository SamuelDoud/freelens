/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiProviderLabels } from "../../ai-chat/common/providers";
import { defaultSubscriptionTokenCap } from "./preferences";
import { costOf, countedTokens, highestBuiltinPrice, priceOf } from "./prices";

import type { AiSpendingPreferences } from "./preferences";
import type { AiTokenUsage } from "./prices";
import type { AiSourceId, AiSourceKind } from "./sources";

/** Whether a model call is part of a chat the user is in, or work Freelens does on its own. */
export type AiWork = "chat" | "background";

/** What a model call was for: "chat", or a kind of background work. */
export type AiFeature = "chat" | "check-model" | "suggested-fix" | "suggest-checks" | "skill-generation";

export const aiFeatureLabels: Record<AiFeature, string> = {
  chat: "Chat",
  "check-model": "Check model",
  "suggested-fix": "Suggested fix",
  "suggest-checks": "Suggest checks",
  "skill-generation": "Skill generation",
};

/** How much of a usage window of a plan was used, as the tool reported it after a call. */
export interface AiPlanWindow {
  /** The tool's name of the window: "five_hour", "seven_day". */
  readonly window: string;
  /** From 0 to 1 */
  readonly utilization: number;
  /** When the window resets, epoch milliseconds */
  readonly resetsAt?: number;
}

export interface AiPlanObservation extends AiPlanWindow {
  readonly at: number;
}

/** One model run, or something the limiter did, in the local usage ledger. */
export interface AiLedgerEntry {
  readonly time: number;
  readonly source: AiSourceId;
  readonly kind: AiSourceKind;
  readonly model: string;
  readonly feature: AiFeature;
  readonly work: AiWork;
  readonly clusterId?: string;
  readonly clusterName?: string;
  readonly chatId?: string;
  readonly tokens: AiTokenUsage;
  readonly costUsd?: number;
  /** Whether the cost is the tool's own figure, Freelens's estimate from the price list, or unknown. */
  readonly cost: "reported" | "estimated" | "none";
  /** Freelens's share of each plan window this run used, from 0 to 1. */
  readonly planShare?: readonly { readonly window: string; readonly share: number; readonly resetsAt?: number }[];
  /**
   * `stopped`: the limiter ended the run; `skipped`: it did not start one; `allowed`: the user let a chat go
   * on; `failed`: the call failed, `note` says how, and what the tool reported before it failed is counted.
   */
  readonly event?: "stopped" | "skipped" | "allowed" | "failed";
  readonly note?: string;
}

/** A limit and how much of it is used. */
export interface AiMeter {
  readonly id: string;
  readonly kind: AiSourceKind;
  /** Undefined for a limit over every source of its kind. */
  readonly source?: AiSourceId;
  /** Undefined for a limit over chats and background work together. */
  readonly work?: AiWork;
  readonly unit: "usd" | "percent" | "tokens";
  readonly used: number;
  readonly limit: number | null;
  /** "this month", "five_hour", "last hour" */
  readonly period: string;
  readonly resetsAt?: number;
  readonly note?: string;
}

export const meterFraction = (meter: AiMeter) =>
  meter.limit === null ? 0 : meter.limit === 0 ? 1 : meter.used / meter.limit;

/** The thresholds the user is told about, as fractions of a limit. */
export const notifyThresholds = [0.5, 0.8, 1] as const;

/** Where a chat is warned: at 80% of its limit. */
export const chatWarnFraction = 0.8;

const hourMs = 60 * 60 * 1000;
const fiveHoursMs = 5 * hourMs;
/** An observation of a plan's usage this recent before a run is what the run's own use is measured from. */
export const freshPlanObservationMs = 15 * 60 * 1000;

/** The start of the billing month that `now` is in, the month starting on `resetDay` at midnight, local time. */
export function periodStart(now: number, resetDay: number): number {
  const date = new Date(now);
  const start = new Date(date.getFullYear(), date.getMonth(), resetDay);

  if (start.getTime() > now) {
    start.setMonth(start.getMonth() - 1);
  }

  return start.getTime();
}

export function periodEnd(now: number, resetDay: number): number {
  const start = new Date(periodStart(now, resetDay));

  start.setMonth(start.getMonth() + 1);

  return start.getTime();
}

type WindowRef = Pick<AiPlanWindow, "window" | "resetsAt">;

const sameWindow = (left: WindowRef, right: WindowRef) =>
  left.window === right.window &&
  (left.resetsAt === undefined ||
    right.resetsAt === undefined ||
    Math.abs(left.resetsAt - right.resetsAt) < 10 * 60 * 1000);

/**
 * How much of a plan window a run used: the rise of the window's usage over the run, when the
 * usage was last seen shortly before the run began, in the same window. Otherwise the run's
 * tokens at the rate learned from earlier runs; nothing when no rate is known yet. Use of the plan
 * outside Freelens at the same time counts against Freelens, which errs on the safe side.
 */
export function attributePlanShare(
  before: AiPlanObservation | undefined,
  after: AiPlanWindow,
  runStartedAt: number,
  tokens: number,
  sharePerToken: number | undefined,
): number {
  if (before && sameWindow(before, after) && runStartedAt - before.at <= freshPlanObservationMs) {
    // The tools report two decimals: 0.29 - 0.28 must be 0.01, not 0.009999….
    return Math.max(0, Math.round((after.utilization - before.utilization) * 1e6) / 1e6);
  }

  return sharePerToken === undefined ? 0 : tokens * sharePerToken;
}

export interface AiSpendInputs {
  readonly now: number;
  readonly preferences: AiSpendingPreferences;
  /** The ledger since at least the start of the billing month and of the longest plan window */
  readonly entries: readonly AiLedgerEntry[];
  /** The latest usage of each window of each source's plan */
  readonly plans: Readonly<Partial<Record<AiSourceId, readonly AiPlanObservation[]>>>;
  readonly kindOf: (source: AiSourceId) => AiSourceKind;
  /** Whether a source reports the cost of its runs itself, as Claude Code does */
  readonly reportsCost: (source: AiSourceId) => boolean;
}

/** US dollars per counted token of a model, from the ledger: what earlier runs cost. */
export function learnedUsdPerToken(entries: readonly AiLedgerEntry[], source: AiSourceId, model: string) {
  let usd = 0;
  let tokens = 0;

  for (const entry of entries) {
    if (entry.source === source && entry.model === model && entry.costUsd !== undefined) {
      usd += entry.costUsd;
      tokens += countedTokens(entry.tokens);
    }
  }

  return tokens > 0 ? usd / tokens : undefined;
}

/** The share of a plan window per counted token, from the ledger: what earlier runs used. */
export function learnedSharePerToken(entries: readonly AiLedgerEntry[], source: AiSourceId, window: string) {
  let share = 0;
  let tokens = 0;

  for (const entry of entries) {
    const part = entry.source === source ? entry.planShare?.find((each) => each.window === window) : undefined;

    if (part && part.share > 0) {
      share += part.share;
      tokens += countedTokens(entry.tokens);
    }
  }

  return tokens > 0 ? share / tokens : undefined;
}

const isLive = (observation: AiPlanObservation, now: number) =>
  observation.resetsAt === undefined || observation.resetsAt > now;

/** Whether the cost of a source's runs is known: reported by the tool, or priced. */
export function knowsCost(inputs: AiSpendInputs, source: AiSourceId, model: string) {
  return (
    inputs.reportsCost(source) ||
    priceOf(model, inputs.preferences.prices) !== undefined ||
    learnedUsdPerToken(inputs.entries, source, model) !== undefined
  );
}

/**
 * The limits that apply to a run of a source, for chats or background work, with what is used of
 * them. `model` is what a run asks for, "" for the backend's default; the overview of the sources
 * names none (`undefined`) and has no run to price.
 */
export function metersFor(inputs: AiSpendInputs, source: AiSourceId, work: AiWork, model?: string): AiMeter[] {
  const { now, preferences, entries } = inputs;
  const kind = inputs.kindOf(source);
  const limitKey = work === "chat" ? "chats" : "background";

  switch (kind) {
    case "pay-per-use": {
      const start = periodStart(now, preferences.resetDay);
      const resetsAt = periodEnd(now, preferences.resetDay);
      const inPeriod = entries.filter((entry) => entry.time >= start && entry.kind === "pay-per-use");
      const usd = (list: readonly AiLedgerEntry[]) => list.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
      const meters: AiMeter[] = [
        {
          id: `pay-per-use:${work}`,
          kind,
          work,
          unit: "usd",
          used: usd(inPeriod.filter((entry) => entry.work === work)),
          limit: preferences.payPerUse[limitKey],
          period: "this month",
          resetsAt,
        },
      ];

      if (preferences.payPerUse.overall !== null) {
        meters.push({
          id: "pay-per-use:overall",
          kind,
          unit: "usd",
          used: usd(inPeriod),
          limit: preferences.payPerUse.overall,
          period: "this month",
          resetsAt,
        });
      }

      const tokenCap = preferences.sources[source]?.tokenCap;

      if (
        work === "background" &&
        (tokenCap !== undefined || (model !== undefined && !knowsCost(inputs, source, model)))
      ) {
        meters.push({
          id: `${source}:background:tokens`,
          kind,
          source,
          work,
          unit: "tokens",
          used: inPeriod
            .filter((entry) => entry.source === source && entry.work === "background")
            .reduce((sum, entry) => sum + countedTokens(entry.tokens), 0),
          limit: tokenCap ?? 0,
          period: "this month",
          resetsAt,
          ...(tokenCap === undefined
            ? {
                note: model
                  ? `No price is known for ${model}: set its price, or a token cap for this source`
                  : `No model is chosen for background work on ${aiProviderLabels[source]}: choose one in the AI digest tab, or set a token cap for the source`,
              }
            : {}),
        });
      }

      return meters;
    }
    case "subscription": {
      const limit = preferences.subscription[limitKey];
      const windows = (inputs.plans[source] ?? []).filter((observation) => isLive(observation, now));

      if (windows.length > 0) {
        return windows.map((observation) => ({
          id: `${source}:${work}:${observation.window}`,
          kind,
          source,
          work,
          unit: "percent" as const,
          used:
            100 *
            entries
              .filter((entry) => entry.source === source && entry.work === work)
              .flatMap((entry) => entry.planShare ?? [])
              .filter((part) => sameWindow(part, observation))
              .reduce((sum, part) => sum + part.share, 0),
          limit,
          period: observation.window,
          resetsAt: observation.resetsAt,
        }));
      }

      // A plan that does not say how much of it is used: background work is capped in tokens.
      if (work !== "background") {
        return [];
      }

      return [
        {
          id: `${source}:background:tokens`,
          kind,
          source,
          work,
          unit: "tokens",
          used: entries
            .filter((entry) => entry.source === source && entry.work === "background" && entry.time > now - fiveHoursMs)
            .reduce((sum, entry) => sum + countedTokens(entry.tokens), 0),
          limit: limit === null ? null : (preferences.sources[source]?.tokenCap ?? defaultSubscriptionTokenCap),
          period: "5 hours",
          note: "The plan's usage is not reported: Freelens counts tokens",
        },
      ];
    }
    case "local":
      return [
        {
          id: `local:${work}`,
          kind,
          work,
          unit: "tokens",
          used: entries
            .filter((entry) => entry.kind === "local" && entry.work === work && entry.time > now - hourMs)
            .reduce((sum, entry) => sum + countedTokens(entry.tokens), 0),
          limit: preferences.local[limitKey],
          period: "last hour",
        },
      ];
  }
}

export interface AiSpendRequest {
  readonly source: AiSourceId;
  readonly model: string;
  readonly work: AiWork;
  /** What the run is expected to use, for background work: it does not start when that would exceed a limit. */
  readonly estimate?: AiTokenUsage;
  /** The user let this chat go on past its limit. */
  readonly allowedPastLimit?: boolean;
}

export interface AiSpendDecision {
  readonly allowed: boolean;
  /** `warn` from 80% of a chat's limit; `over` at 100% */
  readonly level: "ok" | "warn" | "over";
  readonly meters: readonly AiMeter[];
  /** Why it is not allowed, or what the warning is about */
  readonly reason?: string;
}

const formatUsd = (amount: number) => `$${amount < 100 ? amount.toFixed(2) : amount.toFixed(0)}`;

/** A meter's use and limit, for a person: "$3.20 of $10 this month", "12% of 20% (five_hour)". */
export function describeMeter(meter: AiMeter): string {
  const amount = (value: number) =>
    meter.unit === "usd"
      ? formatUsd(value)
      : meter.unit === "percent"
        ? `${value < 1 && value > 0 ? value.toFixed(1) : Math.round(value)}%`
        : `${Math.round(value).toLocaleString("en-US")} tokens`;
  const period = meter.period.replace(/_/g, "-");

  return meter.limit === null
    ? `${amount(meter.used)} ${meter.unit === "percent" ? "of the plan " : ""}(${period}, no limit)`
    : `${amount(meter.used)} of ${amount(meter.limit)} (${period})`;
}

/** What a run is expected to add to a meter. */
export function projected(inputs: AiSpendInputs, meter: AiMeter, request: AiSpendRequest): number {
  if (!request.estimate) {
    return 0;
  }

  const tokens = countedTokens(request.estimate);

  switch (meter.unit) {
    case "tokens":
      return tokens;
    case "usd": {
      const price = priceOf(request.model, inputs.preferences.prices);

      if (price) {
        return costOf(request.estimate, price);
      }

      const learned = learnedUsdPerToken(inputs.entries, request.source, request.model);

      if (learned !== undefined) {
        return tokens * learned;
      }

      // The tool reports the cost, so the model needs no price to run; before it has, the estimate
      // takes the dearest model of the vendor rather than nothing. The estimate is never recorded.
      const dearest = inputs.reportsCost(request.source) ? highestBuiltinPrice(request.source) : undefined;

      return dearest ? costOf(request.estimate, dearest) : 0;
    }
    case "percent":
      return 100 * tokens * (learnedSharePerToken(inputs.entries, request.source, meter.period) ?? 0);
  }
}

/**
 * Whether a run may start, or a running one go on: background work stops at its limit, and does
 * not start when its estimate would go past it; a chat is warned at 80% and stops at 100% unless
 * the user let it go on.
 */
export function decideSpend(inputs: AiSpendInputs, request: AiSpendRequest): AiSpendDecision {
  const meters = metersFor(inputs, request.source, request.work, request.model);
  const limited = meters.filter((meter) => meter.limit !== null);
  const fullest = [...limited].sort((left, right) => meterFraction(right) - meterFraction(left))[0];
  const fraction = fullest ? meterFraction(fullest) : 0;

  if (request.work === "background") {
    for (const meter of limited) {
      const limit = meter.limit as number;

      if (meter.note && limit === 0) {
        return { allowed: false, level: "over", meters, reason: meter.note };
      }

      if (meter.used >= limit) {
        return {
          allowed: false,
          level: "over",
          meters,
          reason: `The limit for background work is reached: ${describeMeter(meter)}`,
        };
      }

      const expected = projected(inputs, meter, request);

      if (meter.used + expected > limit) {
        return {
          allowed: false,
          level: fraction >= chatWarnFraction ? "warn" : "ok",
          meters,
          reason: `This run would go past the limit for background work: ${describeMeter(meter)}, and it is expected to use ${describeMeter({ ...meter, used: expected, limit: null }).replace(/ \(.*$/, "")} more`,
        };
      }
    }

    return { allowed: true, level: fraction >= chatWarnFraction ? "warn" : "ok", meters };
  }

  if (fullest && fraction >= 1) {
    return {
      allowed: request.allowedPastLimit === true,
      level: "over",
      meters,
      reason: `The limit for chats is reached: ${describeMeter(fullest)}`,
    };
  }

  if (fullest && fraction >= chatWarnFraction) {
    return { allowed: true, level: "warn", meters, reason: `Chats have used ${describeMeter(fullest)}` };
  }

  return { allowed: true, level: "ok", meters };
}
