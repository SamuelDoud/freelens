/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, runInAction } from "mobx";
import { countedTokens } from "../../ai-spending/common/prices";
import {
  buildAnalysisPrompt,
  checkModelSystemPrompt,
  estimateTokens,
  maxDigests,
  mergeAnalyses,
  parseAnalysis,
  trendsSince,
} from "../common/analysis";
import { changedMaterially, groupThemesSliced, rankThemes, TemplateMemo } from "../common/themes";

import type { AiBackgroundRunRequest, AiBackgroundRunResult } from "../../ai-spending/common/state";
import type { Finding } from "../../cluster-checks/common/finding";
import type { CheckModelState, ClusterDigest } from "../common/analysis";
import type { AiCheckModelPreferences } from "../common/preferences";
import type { Theme, WarningEventSummary } from "../common/themes";

export interface CheckModelStatus {
  readonly state: "off" | "waiting" | "running" | "idle" | "skipped" | "error";
  readonly message?: string;
  readonly lastRunAt?: number;
  readonly nextRunAt?: number;
}

export interface CheckModelRunnerDependencies {
  readonly clusterId: string;
  readonly clusterName: () => string;
  readonly preferences: () => AiCheckModelPreferences;
  readonly findings: () => readonly Finding[];
  readonly checksLoaded: () => boolean;
  /** The title of a check, for the prompt and the views */
  readonly titleOf: (check: string) => string | undefined;
  /** A short summary of the spec of a theme's workload: its replicas, scheduling and containers */
  readonly workloadSpec?: (theme: Theme) => string | undefined;
  readonly warningEvents: () => Promise<WarningEventSummary[]>;
  readonly runModel: (request: AiBackgroundRunRequest) => Promise<AiBackgroundRunResult>;
  readonly load: () => CheckModelState;
  readonly save: (state: CheckModelState) => void;
  readonly now: () => number;
}

/** The themes the digest and the views show: the top of the ranking. */
const shownThemes = 50;
/** Themes given to the model for the digest besides the ones it analyses */
const digestContext = 15;
const outputTokensPerTheme = 300;
const outputTokensForDigest = 500;
/** A change of the themes runs the model no sooner than this after the last run. */
export const minGapMs = 10 * 60_000;

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);
/** The wait after a failed run doubles for each failure in a row, up to 32 times the interval. */
const maxBackoffDoublings = 5;

/**
 * The AI check model of one cluster: it groups the findings and Warning Events into themes, and
 * when a theme is new or changed materially it asks the model, within its caps and the spend
 * limiter's, for a digest of the cluster and for an analysis and a fix of each such theme. A run
 * in which nothing changed materially calls no model.
 */
export class CheckModelRunner {
  readonly status = observable.box<CheckModelStatus>({ state: "off" }, { deep: false });
  readonly themes = observable.box<readonly Theme[]>([], { deep: false });
  readonly state = observable.box<CheckModelState>(undefined as never, { deep: false });
  private readonly memo = new TemplateMemo();
  private readonly running = observable.box<Promise<void> | undefined>(undefined, { deep: false });

  constructor(private readonly dependencies: CheckModelRunnerDependencies) {
    this.state.set(dependencies.load());
  }

  get titleOf() {
    return (theme: Theme) => this.dependencies.titleOf(theme.check) ?? theme.check;
  }

  get templates() {
    return this.memo;
  }

  setStatus(status: Partial<CheckModelStatus>) {
    runInAction(() => this.status.set({ ...this.status.get(), ...status }));
  }

  private setState(state: CheckModelState) {
    runInAction(() => this.state.set(state));
    this.dependencies.save(state);
  }

  /** The themes of the findings alone, without reading the events: cheap enough to tell a change. */
  async groupFindings(): Promise<Theme[]> {
    const now = this.dependencies.now();

    return rankThemes(await groupThemesSliced(this.dependencies.findings(), [], now, this.memo), now);
  }

  /** Shows the themes of the findings without a run, as when the cluster opens: no model is called. */
  async showThemes() {
    const themes = (await this.groupFindings()).slice(0, shownThemes);

    if (!this.isRunning) {
      runInAction(() => this.themes.set(themes));
    }
  }

  /** Whether a top theme of the findings is new or changed materially since it was analysed. */
  async findingsChangedMaterially(): Promise<boolean> {
    const { analyses } = this.state.get();

    return (await this.groupFindings())
      .slice(0, this.dependencies.preferences().themesPerRun)
      .some((theme) => changedMaterially(theme, analyses[theme.signature]?.mark));
  }

  /** Forgets a theme's analysis: the next run analyses it again. */
  forget(signature: string) {
    const state = this.state.get();
    const { [signature]: _forgotten, ...analyses } = state.analyses;

    this.setState({ ...state, analyses });
  }

  /** What a run that went to the model changes of the state: the tokens it used, and the failures in a row. */
  private afterRun(state: CheckModelState, tokens: number, failed: boolean): CheckModelState {
    return {
      ...state,
      day: { ...state.day, tokens: state.day.tokens + tokens },
      failures: failed ? (state.failures ?? 0) + 1 : 0,
    };
  }

  /** One run; a run asked for while one goes on joins it. */
  run(trigger: "schedule" | "change" | "manual"): Promise<void> {
    const going =
      this.running.get() ??
      this.runOnce(trigger).finally(() => {
        runInAction(() => this.running.set(undefined));
      });

    if (this.running.get() === undefined) runInAction(() => this.running.set(going));

    return going;
  }

  get isRunning() {
    return this.running.get() !== undefined;
  }

  private async runOnce(trigger: "schedule" | "change" | "manual") {
    const preferences = this.dependencies.preferences();
    const now = this.dependencies.now();
    const interval = preferences.intervalMinutes * 60_000;
    let state = this.state.get();
    const nextAfter = (failures = 0) => now + interval * 2 ** Math.min(failures, maxBackoffDoublings);
    let nextRunAt = nextAfter(state.failures);

    if (state.day.date !== dayOf(now)) {
      state = { ...state, day: { date: dayOf(now), themes: 0, tokens: 0 } };
    }

    this.setStatus({ state: "running", message: "Grouping the findings and events into themes", nextRunAt });

    let events: WarningEventSummary[] = [];

    try {
      events = await this.dependencies.warningEvents();
    } catch (error) {
      // The findings are themes enough without the events, which the user may not be allowed to list.
      events = [];
    }

    const findings = this.dependencies.findings();
    const themes = rankThemes(await groupThemesSliced(findings, events, now, this.memo), now);
    const top = themes.slice(0, shownThemes);

    runInAction(() => this.themes.set(top));

    const remainingThemes = Math.max(0, preferences.themesPerDay - state.day.themes);
    let analyse = themes
      .filter((theme) => changedMaterially(theme, state.analyses[theme.signature]?.mark))
      .slice(0, Math.min(preferences.themesPerRun, remainingThemes));
    const previous = state.digests[0];
    const analysedSet = () => new Set(analyse.map((theme) => theme.signature));
    const known = () =>
      themes
        .filter((theme) => !analysedSet().has(theme.signature))
        .slice(0, digestContext)
        .map((theme) => ({ theme, analysis: state.analyses[theme.signature] }));
    const trends = trendsSince(previous, themes.slice(0, digestContext));

    if (analyse.length === 0 && previous && trends.length === 0 && trigger !== "manual") {
      this.setState(state);
      this.setStatus({
        state: "idle",
        message: "Nothing changed materially: no model call",
        lastRunAt: now,
        nextRunAt,
      });

      return;
    }

    const build = () =>
      buildAnalysisPrompt({
        clusterName: this.dependencies.clusterName(),
        now,
        analyse,
        known: known(),
        tail: themes.slice(analyse.length + digestContext),
        totals: { themes: themes.length, findings: findings.length, events: events.length },
        previous,
        titleOf: this.titleOf,
        specOf: this.dependencies.workloadSpec,
        toolCalls: preferences.toolCallsPerRun,
      });
    const estimateOf = (prompt: string) => ({
      input: estimateTokens(checkModelSystemPrompt) + estimateTokens(prompt) + preferences.toolCallsPerRun * 1500,
      output: outputTokensForDigest + analyse.length * outputTokensPerTheme,
    });
    let built = build();
    let estimate = estimateOf(built.prompt);

    // Fewer themes until the run fits its cap.
    while (analyse.length > 0 && estimate.input + estimate.output > preferences.tokensPerRun) {
      analyse = analyse.slice(0, -1);
      built = build();
      estimate = estimateOf(built.prompt);
    }

    const expected = estimate.input + estimate.output;

    if (expected > preferences.tokensPerRun || state.day.tokens + expected > preferences.tokensPerDay) {
      this.setState(state);
      this.setStatus({
        state: "skipped",
        message:
          expected > preferences.tokensPerRun
            ? `Skipped: a run would take about ${expected} tokens, more than the ${preferences.tokensPerRun} a run may use`
            : `Skipped: today's ${preferences.tokensPerDay} tokens are used`,
        lastRunAt: now,
        nextRunAt,
      });

      return;
    }

    this.setStatus({
      state: "running",
      message: analyse.length ? `Analysing ${analyse.length} themes` : "Writing the digest",
    });

    const result = await this.dependencies.runModel({
      feature: "check-model",
      clusterId: this.dependencies.clusterId,
      clusterName: this.dependencies.clusterName(),
      provider: preferences.provider,
      model: preferences.model,
      effort: preferences.effort,
      systemPrompt: checkModelSystemPrompt,
      prompt: built.prompt,
      tools: preferences.toolCallsPerRun > 0 ? ["get_resource", "list_resources", "get_events"] : [],
      maxToolCalls: preferences.toolCallsPerRun,
      estimate,
      maxTokens: Math.min(preferences.tokensPerRun, preferences.tokensPerDay - state.day.tokens),
    });

    if (!result.ok) {
      // A run that started used tokens whether or not it finished; one the limiter did not start did not.
      const failed = result.reason === "error" || (result.reason === "budget" && result.entry !== undefined);

      state = this.afterRun(state, result.entry ? countedTokens(result.entry.tokens) : 0, failed);
      nextRunAt = nextAfter(state.failures);
      this.setState(state);
      this.setStatus({
        state: result.reason === "budget" ? "skipped" : "error",
        message: result.reason === "budget" ? `Skipped by the spending limit: ${result.message}` : result.message,
        lastRunAt: now,
        nextRunAt,
      });

      return;
    }

    const parsed = parseAnalysis(result.text, built.ids);

    state = this.afterRun(state, result.entry ? countedTokens(result.entry.tokens) : expected, !parsed);

    if (!parsed) {
      nextRunAt = nextAfter(state.failures);
      this.setState(state);
      this.setStatus({
        state: "error",
        message: "The model's answer was not the JSON asked for",
        lastRunAt: now,
        nextRunAt,
      });

      return;
    }

    const meta = { now, provider: preferences.provider, model: result.entry?.model || preferences.model };
    const digest: ClusterDigest | undefined = parsed.digest && {
      at: now,
      ...parsed.digest,
      themes: themes.length,
      findings: findings.length,
      events: events.length,
      top: themes
        .slice(0, digestContext)
        .map((theme) => ({ signature: theme.signature, title: this.titleOf(theme), count: theme.count })),
      provider: meta.provider,
      model: meta.model,
    };

    this.setState({
      analyses: mergeAnalyses(state.analyses, parsed, meta, analyse),
      digests: digest ? [digest, ...state.digests].slice(0, maxDigests) : state.digests,
      day: { ...state.day, themes: state.day.themes + analyse.length },
    });
    this.setStatus({
      state: "idle",
      message: `Analysed ${parsed.themes.length} of ${themes.length} themes`,
      lastRunAt: now,
      nextRunAt: nextAfter(),
    });
  }
}
