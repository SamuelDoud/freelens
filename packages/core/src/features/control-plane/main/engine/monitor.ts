/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { historyRangeOf, retryDelayMs } from "../sources/source-runner";
import { SeriesStore } from "./series-store";

import type { CatalogId } from "../../common/catalog";
import type { ProviderSelection } from "../../common/detection";
import type { NodeSignal, SourceDefinition } from "../../common/provider";
import type { ControlPlaneRange, WebhookView } from "../../common/summary";
import type {
  ClusterFetch,
  HistoryResult,
  SourceResult,
  SourceRunner,
  SourceRunnerFactory,
} from "../sources/source-runner";
import type { ReduceStream } from "./reduce-stream";
import type { SeriesStoreLimits } from "./series-store";

/** Sampling goes on this long after the page's last request, so a quick return keeps the series whole. */
export const viewGraceMs = 60_000;

/** The AI tool's two samples, when the page is closed, are this far apart. */
export const reportSampleGapMs = 10_000;

export interface MonitorDependencies {
  readonly clusterId?: string;
  readonly selection: ProviderSelection;
  readonly fetch: ClusterFetch;
  readonly reduce: ReduceStream;
  readonly runnerFactories: readonly SourceRunnerFactory[];
  readonly now: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly storeLimits?: SeriesStoreLimits;
  /** Told once of each mapped family whose HELP says it is deprecated. */
  readonly onDeprecated?: (family: string) => void;
}

export interface SourceRuntime {
  readonly definition: SourceDefinition;
  /** Missing for a kind this version cannot read. */
  readonly runner?: SourceRunner;
  last?: SourceResult;
  inFlight?: Promise<SourceResult>;
  timer?: ReturnType<typeof setTimeout>;
  intervalMs: number;
  /** A fallback that no metric needed at its last turn. */
  idle: boolean;
  /** A history source's last answer: for one range at a time, kept until its refresh is due. */
  history?: { range: ControlPlaneRange; result?: HistoryResult; inFlight?: Promise<HistoryResult> };
}

/** A history source is read again no sooner than this, unless it says otherwise. */
export const defaultHistoryRefreshSeconds = 300;

const isHistory = (source: SourceDefinition) => source.role !== "live";

const isLive = (source: SourceDefinition) => source.role !== "history";

/**
 * The live sampling of one cluster's control plane. Each source has one request in flight at most
 * and its own timer; a slow source stretches its interval to three times its duration. Sampling
 * runs only while the page asks for it, and stops at once when the page is hidden.
 */
export class ControlPlaneMonitor {
  readonly store: SeriesStore;
  readonly sources: readonly SourceRuntime[];
  webhooks?: { readonly list: readonly WebhookView[]; readonly hidden: number };
  apiserverLeases?: number;
  node?: NodeSignal | null;
  readonly deprecated = new Set<string>();
  sampledSince?: number;
  /** When the page last asked, or the AI tool last read. */
  lastUsedAt: number;

  private lastViewedAt = Number.NEGATIVE_INFINITY;
  private paused = false;
  private disposed = false;
  private readonly abort = new AbortController();

  constructor(private readonly dependencies: MonitorDependencies) {
    this.store = new SeriesStore(dependencies.storeLimits);
    this.lastUsedAt = dependencies.now();
    this.sources = dependencies.selection.provider.sources.map((definition) => ({
      definition,
      runner: dependencies.runnerFactories.find(({ kind }) => kind === definition.kind)?.create(definition),
      intervalMs: (definition.cadence.liveSeconds ?? 15) * 1000,
      idle: false,
    }));
  }

  get selection() {
    return this.dependencies.selection;
  }

  /** The page asked: keep sampling, and start the sources that are not running. */
  touch(): void {
    if (this.disposed) return;

    this.lastViewedAt = this.dependencies.now();
    this.lastUsedAt = this.lastViewedAt;
    this.paused = false;

    for (const runtime of this.sources) {
      if (runtime.runner && isLive(runtime.definition) && !runtime.timer && !runtime.inFlight) {
        this.schedule(runtime, 0);
      }
    }
  }

  /** The page was hidden. */
  pause(): void {
    this.paused = true;

    for (const runtime of this.sources) {
      clearTimeout(runtime.timer);
      runtime.timer = undefined;
    }
  }

  isSampling(): boolean {
    return !this.disposed && !this.paused && this.dependencies.now() - this.lastViewedAt < viewGraceMs;
  }

  /** The shortest interval of the live sources, which the page polls at. */
  intervalMs(): number {
    return Math.min(...this.sources.filter(({ runner }) => runner).map(({ intervalMs }) => intervalMs));
  }

  /** The first source in order of preference whose last sample gave the metric. */
  supplierOf(id: CatalogId): SourceRuntime | undefined {
    return this.sources.find((runtime) => runtime.last?.metrics.has(id));
  }

  replicasSeen(): number {
    return Math.max(0, ...this.sources.map(({ runner }) => runner?.replicasSeen?.() ?? 0));
  }

  /**
   * For the AI tool: when nothing was sampled in the last minute, two samples ten seconds apart,
   * so that rates have a value. It never starts the page's sampling.
   */
  async sampleForReport(): Promise<void> {
    const { now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = this.dependencies;

    this.lastUsedAt = now();

    const last = this.store.lastTime();

    if (last !== undefined && now() - last < viewGraceMs) {
      return;
    }

    await this.sampleAll();
    await wait(reportSampleGapMs);
    await this.sampleAll();
  }

  async sampleAll(): Promise<void> {
    const live = this.sources.filter(({ runner, definition }) => runner && isLive(definition));

    await Promise.all(live.filter(({ definition }) => !definition.fallback).map((runtime) => this.sample(runtime)));
    await Promise.all(
      live
        .filter((runtime) => runtime.definition.fallback && this.fallbackNeeded(runtime))
        .map((runtime) => this.sample(runtime)),
    );
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    this.abort.abort();
    this.store.clear();
  }

  private schedule(runtime: SourceRuntime, delayMs: number) {
    runtime.timer = setTimeout(() => void this.tick(runtime), delayMs);
    runtime.timer.unref?.();
  }

  private async tick(runtime: SourceRuntime) {
    runtime.timer = undefined;

    if (!this.isSampling()) {
      return;
    }

    if (runtime.definition.fallback && !this.fallbackNeeded(runtime)) {
      runtime.idle = true;
    } else {
      runtime.idle = false;
      await this.sample(runtime);
    }

    if (this.isSampling() && !runtime.timer) {
      this.schedule(runtime, runtime.intervalMs);
    }
  }

  /** A fallback runs only once the sources before it sampled and still leave one of its metrics without data. */
  private fallbackNeeded(runtime: SourceRuntime): boolean {
    const earlier = this.sources
      .slice(0, this.sources.indexOf(runtime))
      .filter(({ definition }) => !definition.fallback);

    return Object.keys(runtime.definition.mappings).some((id) => {
      const mappers = earlier.filter(({ definition }) => id in definition.mappings);

      // A rate waiting for its second sample is on its way, not missing.
      const supplied = ({ last }: SourceRuntime) =>
        last?.metrics.has(id as CatalogId) || last?.missing.get(id as CatalogId)?.reason === "sampling";

      return mappers.every(({ last }) => last !== undefined) && !mappers.some(supplied);
    });
  }

  private sample(runtime: SourceRuntime): Promise<SourceResult> {
    if (!runtime.inFlight) {
      runtime.inFlight = this.run(runtime).finally(() => {
        runtime.inFlight = undefined;
      });
    }

    return runtime.inFlight;
  }

  /** The history sources, each with its answer for the range: read when the range is new, or its answer is due for a refresh. */
  async history(range: Exclude<ControlPlaneRange, "live">): Promise<SourceRuntime[]> {
    const { fetch, reduce, now, clusterId } = this.dependencies;
    const sources = this.sources.filter(({ runner, definition }) => runner?.history && isHistory(definition));

    this.lastUsedAt = now();

    await Promise.all(
      sources.map((runtime) => {
        const known = runtime.history?.range === range ? runtime.history : undefined;

        if (known?.inFlight) {
          return known.inFlight;
        }

        const refreshMs = (runtime.definition.cadence.historyRefreshSeconds ?? defaultHistoryRefreshSeconds) * 1000;
        const result = known?.result;
        // A source that gave nothing is asked again soon: a fix in the settings shows without waiting
        // for a refresh, and the cloud's own back-off keeps a failing cloud from being called often.
        const due =
          !result ||
          (result.unavailable
            ? now() >= (result.unavailable.retryAt ?? result.time + retryDelayMs)
            : now() - result.time >= refreshMs);

        if (!due) {
          return result;
        }

        const entry: NonNullable<SourceRuntime["history"]> = { range, ...(result ? { result } : {}) };

        entry.inFlight = runtime.runner!.history!(
          { clusterId, fetch, reduce, now, signal: this.abort.signal },
          historyRangeOf(range, now()),
        )
          .then((answer) => {
            entry.result = answer;

            return answer;
          })
          .finally(() => {
            entry.inFlight = undefined;
          });
        // One range at a time: the answer for another range is let go.
        runtime.history = entry;

        return entry.inFlight;
      }),
    );

    return sources;
  }

  private async run(runtime: SourceRuntime): Promise<SourceResult> {
    const { fetch, reduce, now, clusterId } = this.dependencies;
    const result = await runtime.runner!.run({ clusterId, fetch, reduce, now, signal: this.abort.signal });

    if (this.disposed) {
      return result;
    }

    runtime.last = result;
    this.sampledSince ??= result.time;

    const baseMs = (runtime.definition.cadence.liveSeconds ?? 15) * 1000;

    runtime.intervalMs = result.durationMs > baseMs / 3 ? Math.max(baseMs, 3 * result.durationMs) : baseMs;

    // A source that gave nothing is tried again when it said, or after the usual retry delay.
    if (result.unavailable) {
      runtime.intervalMs = Math.max(runtime.intervalMs, (result.unavailable.retryAt ?? 0) - now(), retryDelayMs);
    }

    for (const [id, metric] of result.metrics) {
      if (this.supplierOf(id) === runtime) {
        this.store.append(id, result.time, metric.values, metric.checks);
      }
    }

    if (result.webhooks) this.webhooks = result.webhooks;
    if (result.apiserverLeases !== undefined) this.apiserverLeases = result.apiserverLeases;
    if (result.node !== undefined) this.node = result.node;
    for (const family of result.deprecated ?? []) {
      if (!this.deprecated.has(family)) {
        this.deprecated.add(family);
        this.dependencies.onDeprecated?.(family);
      }
    }

    return result;
  }
}
