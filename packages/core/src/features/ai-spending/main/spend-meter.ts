/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiProviderIds, aiProviderLabels } from "../../ai-chat/common/providers";
import {
  aiFeatureLabels,
  attributePlanShare,
  decideSpend,
  describeMeter,
  learnedSharePerToken,
  learnedUsdPerToken,
  meterFraction,
  metersFor,
  notifyThresholds,
  periodEnd,
  periodStart,
  projected,
} from "../common/accounting";
import { addTokens, costOf, countedTokens, noTokens, priceOf } from "../common/prices";
import { aiSourceKindLabels } from "../common/sources";

import type {
  AiFeature,
  AiLedgerEntry,
  AiMeter,
  AiPlanObservation,
  AiPlanWindow,
  AiSpendDecision,
  AiSpendInputs,
  AiWork,
} from "../common/accounting";
import type { AiSpendingPreferences } from "../common/preferences";
import type { AiTokenUsage } from "../common/prices";
import type { AiBillingHint, AiSourceId, AiSourceKind } from "../common/sources";
import type { AiSpendingState } from "../common/state";

export interface AiLedger {
  /** The entries since a time, oldest first. */
  load: (since: number) => Promise<AiLedgerEntry[]>;
  append: (entry: AiLedgerEntry) => Promise<void>;
}

export interface AiSpendMeterDependencies {
  preferences: () => AiSpendingPreferences;
  /** What Freelens found out about how a source is paid for; undefined when it could not tell. */
  detected: (source: AiSourceId) => AiBillingHint | undefined;
  available: (source: AiSourceId) => boolean;
  label: (source: AiSourceId) => string;
  ledger: AiLedger;
  now: () => number;
  /** Tells the user a limit crossed a threshold. */
  notify: (text: string, level: "info" | "error") => void;
  publish: (state: AiSpendingState) => void;
  logWarn: (message: string) => void;
}

/** Who a run is for and what it runs. */
export interface AiRunInfo {
  readonly source: AiSourceId;
  readonly model: string;
  readonly work: AiWork;
  readonly feature: AiFeature;
  readonly clusterId?: string;
  readonly clusterName?: string;
  readonly chatId?: string;
}

/**
 * What a background run reserves of the limits it runs under, in multiples of its estimate: the
 * estimate is a guess, and a run that goes past its reservation is stopped by the tool's own budget.
 */
export const reservationFactor = 3;

// Claude Code reports the cost of each turn, a subscription's too, at the list price.
const reportsCost = (source: AiSourceId) => source === "claude";

/** The ledger kept in memory: back to the start of the billing month, and a week for the plan windows. */
const memoryMs = 8 * 24 * 60 * 60 * 1000;

/** A refusal like the one logged last is not logged again within this time. */
const skippedRepeatMs = 60 * 60 * 1000;
const recentShown = 30;

/**
 * The spend limiter: what every model run of Freelens used, by source, model, feature and
 * cluster, and whether the next one may run. The chat host asks it before each run and tells it
 * the usage each tool reports while the run goes on; the run is stopped before its next model
 * call when it goes past a limit.
 */
export class AiSpendMeter {
  private entries: AiLedgerEntry[] = [];
  private readonly lastSkipped = new Map<string, { note: string; time: number }>();
  private readonly plans = new Map<AiSourceId, Map<string, AiPlanObservation>>();
  private readonly notified = new Set<string>();
  private readonly loading: Promise<void>;
  /** The runs that go on, which the next decision counts: what they reserved, or what they used if more. */
  private readonly active = new Set<AiMeteredRun>();

  constructor(private readonly dependencies: AiSpendMeterDependencies) {
    this.loading = this.load();
  }

  private async load() {
    try {
      const loaded = await this.dependencies.ledger.load(this.keepSince());

      this.entries = [...loaded, ...this.entries];
    } catch (error) {
      this.dependencies.logWarn(`[AI-SPENDING]: could not read the usage ledger: ${String(error)}`);
    }
  }

  /** Waits for the ledger to be read, so that the first decision knows what was spent before. */
  ready() {
    return this.loading;
  }

  kindOf(source: AiSourceId): AiSourceKind {
    // An unknown source is taken as billed: its spending is then limited rather than not.
    return (
      this.dependencies.preferences().sources[source]?.kind ?? this.dependencies.detected(source)?.kind ?? "pay-per-use"
    );
  }

  private keepSince() {
    const now = this.dependencies.now();

    return Math.min(periodStart(now, this.dependencies.preferences().resetDay), now - memoryMs);
  }

  inputs(extra: readonly AiLedgerEntry[] = []): AiSpendInputs {
    const now = this.dependencies.now();

    return {
      now,
      preferences: this.dependencies.preferences(),
      entries: [...this.entries, ...extra],
      plans: Object.fromEntries([...this.plans].map(([source, windows]) => [source, [...windows.values()]])),
      kindOf: (source) => this.kindOf(source),
      reportsCost,
    };
  }

  /**
   * What the runs that go on count for: one entry each. `reserved` counts a run at what it reserved
   * when that is more than it has used; otherwise only what it has used so far. A reservation of a
   * run that never ended, as when its tool was lost, stops counting after a long while.
   */
  activeEntries(options: { except?: AiMeteredRun; reserved: boolean }): AiLedgerEntry[] {
    const now = this.dependencies.now();

    for (const run of this.active) {
      if (run.reservationEndsAt !== undefined && now > run.reservationEndsAt) {
        this.active.delete(run);
        this.dependencies.logWarn(
          `[AI-SPENDING]: the run of ${describeRun(run.info)} did not end in time: its reservation is released`,
        );
      }
    }

    return [...this.active].filter((run) => run !== options.except).map((run) => run.countedEntry(options.reserved));
  }

  decide(info: AiRunInfo, options: { estimate?: AiTokenUsage; allowedPastLimit?: boolean } = {}): AiSpendDecision {
    return decideSpend(this.inputs(this.activeEntries({ reserved: true })), {
      source: info.source,
      model: info.model,
      work: info.work,
      ...options,
    });
  }

  /** Starts metering a run the limiter let start. */
  start(info: AiRunInfo, reservation: AiReservation = {}): AiMeteredRun {
    const run = new AiMeteredRun(
      this,
      info,
      this.dependencies.now(),
      new Map(this.plans.get(info.source) ?? []),
      reservation,
    );

    this.active.add(run);

    return run;
  }

  /**
   * Decides and starts in one step, so that a run that starts reserves its share before the next
   * decision: two runs that each fit the remaining budget alone do not both start when together
   * they would go past it. A run with an estimate reserves `reservationFactor` times that, at most
   * what is left of the money limits.
   */
  admit(
    info: AiRunInfo,
    options: { estimate: AiTokenUsage; timeoutMs: number },
  ): { decision: AiSpendDecision; run?: AiMeteredRun } {
    const decision = this.decide(info, { estimate: options.estimate });

    if (!decision.allowed) {
      return { decision };
    }

    const inputs = this.inputs(this.activeEntries({ reserved: true }));
    const request = { source: info.source, model: info.model, work: info.work, estimate: options.estimate };
    const money = decision.meters.filter((meter) => meter.unit === "usd" && meter.limit !== null);
    const headroom = Math.min(...money.map((meter) => (meter.limit as number) - meter.used));
    const expectedUsd = money.length ? projected(inputs, money[0], request) : 0;
    const reservedUsd = money.length ? Math.max(0, Math.min(headroom, expectedUsd * reservationFactor)) : undefined;

    return {
      decision,
      run: this.start(info, {
        ...(reservedUsd !== undefined ? { usd: reservedUsd } : {}),
        tokens: countedTokens(options.estimate) * reservationFactor,
        endsAt: this.dependencies.now() + 2 * options.timeoutMs,
      }),
    };
  }

  release(run: AiMeteredRun) {
    this.active.delete(run);
  }

  /** The latest usage of a plan's windows, as a tool reported it. */
  observePlan(source: AiSourceId, windows: readonly AiPlanWindow[]) {
    const known = this.plans.get(source) ?? new Map<string, AiPlanObservation>();
    const at = this.dependencies.now();

    for (const window of windows) {
      known.set(window.window, { ...window, at });
    }

    this.plans.set(source, known);
  }

  /** Writes an entry to the ledger, tells the user about limits it crossed, and the views what changed. */
  record(entry: AiLedgerEntry) {
    this.entries.push(entry);

    const since = this.keepSince();

    if (this.entries[0] && this.entries[0].time < since) {
      this.entries = this.entries.filter((each) => each.time >= since);
    }

    void this.dependencies.ledger
      .append(entry)
      .catch((error) => this.dependencies.logWarn(`[AI-SPENDING]: could not write the usage ledger: ${String(error)}`));
    this.notifyCrossed(entry.source, entry.work);
    this.publish();
  }

  /** The user let a chat go on past its limit: that is logged, as the limiter's own decisions are. */
  allowPastLimit(info: AiRunInfo, reason: string) {
    this.record(this.eventEntry(info, "allowed", reason));
  }

  /**
   * The limiter did not start a run, or stopped one: logged with why. A refusal that repeats the
   * last one for the same source, feature and cluster within the hour is not written again: a user
   * at the limit with many clusters would otherwise fill the ledger with them.
   */
  logEvent(info: AiRunInfo, event: "skipped" | "stopped", reason: string) {
    if (event === "skipped") {
      const key = `${info.source}\0${info.feature}\0${info.clusterId ?? info.clusterName ?? ""}`;
      const now = this.dependencies.now();
      const last = this.lastSkipped.get(key);

      if (last && last.note === reason && now - last.time < skippedRepeatMs) {
        return;
      }

      this.lastSkipped.set(key, { note: reason, time: now });
    }

    this.record(this.eventEntry(info, event, reason));
  }

  private eventEntry(info: AiRunInfo, event: AiLedgerEntry["event"], note: string): AiLedgerEntry {
    return {
      time: this.dependencies.now(),
      ...info,
      kind: this.kindOf(info.source),
      tokens: noTokens,
      cost: "none",
      event,
      note,
    };
  }

  /** What a finished run used, as a ledger entry. */
  entryOf(
    run: AiMeteredRun,
    tokens: AiTokenUsage,
    reportedCost: number | undefined,
    extra: Partial<AiLedgerEntry> = {},
  ): AiLedgerEntry {
    const { info } = run;
    const kind = this.kindOf(info.source);
    const price = priceOf(info.model, this.dependencies.preferences().prices);
    const learned = learnedUsdPerToken(this.entries, info.source, info.model);
    const counted = countedTokens(tokens);
    const costUsd =
      reportedCost ?? (price ? costOf(tokens, price) : learned !== undefined ? counted * learned : undefined);
    const planShare = [...run.planAfter.values()].map((after) => ({
      window: after.window,
      share: attributePlanShare(
        run.planBefore.get(after.window),
        after,
        run.startedAt,
        counted,
        learnedSharePerToken(this.entries, info.source, after.window),
      ),
      ...(after.resetsAt !== undefined ? { resetsAt: after.resetsAt } : {}),
    }));

    return {
      time: this.dependencies.now(),
      ...info,
      kind,
      tokens,
      ...(costUsd !== undefined ? { costUsd } : {}),
      cost: reportedCost !== undefined ? "reported" : costUsd !== undefined ? "estimated" : "none",
      ...(planShare.length ? { planShare } : {}),
      ...extra,
    };
  }

  private notifyCrossed(source: AiSourceId, work: AiWork) {
    const now = this.dependencies.now();

    for (const meter of metersFor(this.inputs(), source, work)) {
      const fraction = meterFraction(meter);
      const crossed = [...notifyThresholds].reverse().find((threshold) => fraction >= threshold);

      if (meter.limit === null || crossed === undefined) {
        continue;
      }

      // Once per threshold, per period of the limit.
      const period = meter.resetsAt ?? Math.floor(now / (meter.period === "last hour" ? 3_600_000 : 18_000_000));
      const key = `${meter.id}:${period}:${crossed}`;

      if (this.notified.has(key)) {
        continue;
      }

      for (const threshold of notifyThresholds) {
        if (threshold <= crossed) this.notified.add(`${meter.id}:${period}:${threshold}`);
      }

      this.dependencies.notify(this.noticeText(meter, crossed), crossed >= 1 ? "error" : "info");
    }
  }

  private noticeText(meter: AiMeter, crossed: number) {
    const who = meter.source ? this.dependencies.label(meter.source) : aiSourceKindLabels[meter.kind];
    const what = meter.work === "chat" ? "chats" : meter.work === "background" ? "background work" : "all use";
    const percent = Math.round(crossed * 100);

    if (crossed >= 1) {
      return meter.work === "chat"
        ? `AI spending: ${who} ${what} reached the limit, ${describeMeter(meter)}. Chats stop until you let them go on.`
        : `AI spending: ${who} ${what} reached the limit, ${describeMeter(meter)}. Background AI work is paused.`;
    }

    return `AI spending: ${who} ${what} at ${percent}% of the limit, ${describeMeter(meter)}.`;
  }

  state(): AiSpendingState {
    const now = this.dependencies.now();
    const preferences = this.dependencies.preferences();
    const inputs = this.inputs();
    const meters = new Map<string, AiMeter>();

    for (const source of aiProviderIds) {
      if (!this.dependencies.available(source)) continue;

      for (const work of ["background", "chat"] as const) {
        for (const meter of metersFor(inputs, source, work)) meters.set(meter.id, meter);
      }
    }

    return {
      sources: aiProviderIds.map((id) => {
        const detected = this.dependencies.detected(id);

        return {
          id,
          label: this.dependencies.label(id) || aiProviderLabels[id],
          kind: this.kindOf(id),
          ...(detected ? { detected } : {}),
          overridden: preferences.sources[id]?.kind !== undefined,
          available: this.dependencies.available(id),
          reportsPlanUsage: (this.plans.get(id)?.size ?? 0) > 0,
        };
      }),
      meters: [...meters.values()],
      recent: this.entries.slice(-recentShown).reverse(),
      periodStart: periodStart(now, preferences.resetDay),
      periodEnd: periodEnd(now, preferences.resetDay),
    };
  }

  publish() {
    this.dependencies.publish(this.state());
  }
}

/** What a run holds back of the limits while it goes on. */
export interface AiReservation {
  readonly usd?: number;
  readonly tokens?: number;
  /** When the reservation stops counting if the run never ended */
  readonly endsAt?: number;
}

/** One run as it goes on: the usage the tool reports, and whether it may go on. */
export class AiMeteredRun {
  /** The usage of each model call, by message: a message is reported again for each of its blocks. */
  private readonly calls = new Map<string, AiTokenUsage>();
  private unkeyed: AiTokenUsage = noTokens;
  private final?: { usage: AiTokenUsage; costUsd?: number };
  readonly planAfter = new Map<string, AiPlanWindow>();
  private finished = false;

  constructor(
    private readonly meter: AiSpendMeter,
    readonly info: AiRunInfo,
    readonly startedAt: number,
    readonly planBefore: ReadonlyMap<string, AiPlanObservation>,
    private readonly reservation: AiReservation = {},
  ) {}

  /** What the run may spend in money, for a tool that can stop itself there; undefined when no money limit applies. */
  get reservedUsd() {
    return this.reservation.usd;
  }

  get reservationEndsAt() {
    return this.reservation.endsAt;
  }

  /** The run as the limits count it while it goes on: its usage so far, or its reservation if that is more. */
  countedEntry(reserved: boolean): AiLedgerEntry {
    const used = this.meter.entryOf(this, this.tokens, this.final?.costUsd);

    if (!reserved) {
      return used;
    }

    const reservedTokens = this.reservation.tokens ?? 0;
    const costUsd = Math.max(used.costUsd ?? 0, this.reservation.usd ?? 0);

    return {
      ...used,
      ...(costUsd > 0 ? { costUsd, cost: used.cost === "none" ? "estimated" : used.cost } : {}),
      tokens:
        countedTokens(used.tokens) >= reservedTokens
          ? used.tokens
          : { input: reservedTokens, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  }

  get tokens(): AiTokenUsage {
    return this.final?.usage ?? [...this.calls.values()].reduce(addTokens, this.unkeyed);
  }

  usage(usage: AiTokenUsage, options: { final?: boolean; messageId?: string; costUsd?: number } = {}) {
    if (options.final) {
      // A tool that reports the whole turn at the end: its figure replaces the sum of the calls.
      this.final = { usage, costUsd: options.costUsd };
    } else if (options.messageId) {
      this.calls.set(options.messageId, usage);
    } else {
      this.unkeyed = addTokens(this.unkeyed, usage);
    }
  }

  plan(windows: readonly AiPlanWindow[]) {
    for (const window of windows) this.planAfter.set(window.window, window);

    this.meter.observePlan(this.info.source, windows);
  }

  /** Whether the run may go on to its next model call, with what it has used so far counted. */
  check(allowedPastLimit = false): AiSpendDecision {
    const provisional = this.meter.entryOf(this, this.tokens, this.final?.costUsd);
    // The others count for what they have used: this run already holds its own reservation, and is limited by its own usage.
    const others = this.meter.activeEntries({ except: this, reserved: false });

    return decideSpend(this.meter.inputs([provisional, ...others]), {
      source: this.info.source,
      model: this.info.model,
      work: this.info.work,
      allowedPastLimit,
    });
  }

  /** Records the run in the ledger, once. */
  finish(extra: Partial<AiLedgerEntry> = {}): AiLedgerEntry | undefined {
    if (this.finished) {
      return undefined;
    }

    this.finished = true;
    this.meter.release(this);

    const entry = this.meter.entryOf(this, this.tokens, this.final?.costUsd, extra);

    this.meter.record(entry);

    return entry;
  }

  /** Ends a run that used nothing, as one stopped before its tool started: nothing is recorded. */
  cancel() {
    this.finished = true;
    this.meter.release(this);
  }
}

export const describeRun = (info: AiRunInfo) =>
  `${aiFeatureLabels[info.feature]}${info.clusterName ? ` on ${info.clusterName}` : ""}`;
