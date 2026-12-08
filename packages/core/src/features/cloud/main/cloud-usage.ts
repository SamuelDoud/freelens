/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { crossedThreshold, decideBilledCall, describeLimit, formatUsd, monthlyLimitUsd } from "../common/cost-limit";

import type { CloudId } from "../common/clouds";
import type { BilledDecision, CountedCluster } from "../common/cost-limit";
import type { CloudPreferences } from "../common/preferences";
import type { CloudCallRecord, CloudUsageState } from "../common/state";

/** What is kept of a month: the call inventory and what the limit needs. Small, whatever the number of calls. */
export interface CloudMonthUsage {
  readonly month: string;
  readonly operations: Record<string, { cloud: CloudId; count: number; lastCall: number; costUsd: number }>;
  /** The clusters with a billed read this month, with the most nodes seen and what they spent. */
  readonly clusters: Record<string, { name: string; nodes: number; costUsd: number }>;
  spentUsd: number;
  /** The highest the scaled limit was this month: it never goes down within the month. */
  highWaterUsd: number;
  /** The thresholds the user was told about this month. */
  notified: number[];
}

export interface CloudUsageStore {
  load: (month: string) => Promise<unknown>;
  save: (month: string, usage: CloudMonthUsage) => Promise<void>;
  /** Removes the months before this one. */
  removeBefore: (month: string) => Promise<void>;
}

export interface CloudUsageDependencies {
  readonly preferences: () => CloudPreferences;
  /** The node count Freelens detected for the cluster, for the scaled limit. */
  readonly nodesOf: (clusterId: string) => number;
  readonly store: CloudUsageStore;
  readonly now: () => number;
  readonly notify: (text: string, level: "info" | "error") => void;
  readonly publish: (state: CloudUsageState) => void;
  readonly logWarn: (message: string) => void;
  /** Saves after a free call are put together over this long; a billed call is saved at once. */
  readonly saveDelayMs?: number;
  /** The views are told at most this often. */
  readonly publishIntervalMs?: number;
}

/** The latest calls the settings page shows live. */
export const recentCallsKept = 200;
/** Months of the inventory kept on disk. */
export const monthsKept = 13;

/** The local month of a time, as `YYYY-MM`. */
export const monthOf = (time: number) => {
  const date = new Date(time);

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

const monthsBefore = (month: string, count: number) => {
  const [year, number] = month.split("-").map(Number);

  return monthOf(new Date(year, number - 1 - count, 1).getTime());
};

const emptyMonth = (month: string): CloudMonthUsage => ({
  month,
  operations: {},
  clusters: {},
  spentUsd: 0,
  highWaterUsd: 0,
  notified: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

/** A month read from disk, with anything malformed left out. */
export const readMonthUsage = (month: string, value: unknown): CloudMonthUsage => {
  if (!isRecord(value) || value.month !== month) {
    return emptyMonth(month);
  }

  const operations = isRecord(value.operations) ? value.operations : {};
  const clusters = isRecord(value.clusters) ? value.clusters : {};

  return {
    month,
    operations: Object.fromEntries(
      Object.entries(operations).flatMap(([id, row]) =>
        isRecord(row) && typeof row.cloud === "string"
          ? [
              [
                id,
                {
                  cloud: row.cloud as CloudId,
                  count: finite(row.count),
                  lastCall: finite(row.lastCall),
                  costUsd: finite(row.costUsd),
                },
              ],
            ]
          : [],
      ),
    ),
    clusters: Object.fromEntries(
      Object.entries(clusters).flatMap(([id, row]) =>
        isRecord(row)
          ? [
              [
                id,
                {
                  name: typeof row.name === "string" ? row.name : id,
                  nodes: finite(row.nodes),
                  costUsd: finite(row.costUsd),
                },
              ],
            ]
          : [],
      ),
    ),
    spentUsd: finite(value.spentUsd),
    highWaterUsd: finite(value.highWaterUsd),
    notified: Array.isArray(value.notified)
      ? value.notified.filter((each): each is number => typeof each === "number")
      : [],
  };
};

/** A billed call that may go ahead: what it holds back of the limit until it is settled. */
export interface CloudReservation {
  readonly estimatedUsd: number;
  settle: (costUsd: number) => void;
}

/**
 * The cost guard and the call inventory: every cloud call is counted here, by operation, for the
 * month; a billed call reserves its estimate before it is made and is counted at its actual cost
 * after, and none is made past the month's limit.
 */
export class CloudUsage {
  private current: CloudMonthUsage;
  private readonly recent: CloudCallRecord[] = [];
  private readonly reserved = new Set<{ usd: number }>();
  private readonly loading: Promise<void>;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private publishTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPublish = 0;
  private saving: Promise<void> = Promise.resolve();
  private dirty = false;

  constructor(private readonly dependencies: CloudUsageDependencies) {
    this.current = emptyMonth(monthOf(dependencies.now()));
    this.loading = this.load(this.current.month);
  }

  private async load(month: string) {
    try {
      const loaded = readMonthUsage(month, await this.dependencies.store.load(month));

      if (this.current.month === month) {
        this.current = this.merge(loaded, this.current);
      }
    } catch (error) {
      this.dependencies.logWarn(`[CLOUD]: could not read the cloud usage of ${month}: ${String(error)}`);
    }
  }

  /** What was counted before the file was read is added to what the file holds. */
  private merge(loaded: CloudMonthUsage, early: CloudMonthUsage): CloudMonthUsage {
    for (const [id, row] of Object.entries(early.operations)) {
      const known = loaded.operations[id];

      loaded.operations[id] = known
        ? {
            cloud: row.cloud,
            count: known.count + row.count,
            lastCall: Math.max(known.lastCall, row.lastCall),
            costUsd: known.costUsd + row.costUsd,
          }
        : row;
    }

    for (const [id, row] of Object.entries(early.clusters)) {
      const known = loaded.clusters[id];

      loaded.clusters[id] = known
        ? { name: row.name, nodes: Math.max(known.nodes, row.nodes), costUsd: known.costUsd + row.costUsd }
        : row;
    }

    loaded.spentUsd += early.spentUsd;
    loaded.highWaterUsd = Math.max(loaded.highWaterUsd, early.highWaterUsd);

    return loaded;
  }

  ready() {
    return this.loading;
  }

  private month(): CloudMonthUsage {
    const month = monthOf(this.dependencies.now());

    if (this.current.month !== month) {
      this.current = emptyMonth(month);
      void this.load(month);
      void this.dependencies.store
        .removeBefore(monthsBefore(month, monthsKept))
        .catch((error) => this.dependencies.logWarn(`[CLOUD]: could not remove old cloud usage: ${String(error)}`));
    }

    return this.current;
  }

  private countedClusters(month: CloudMonthUsage): CountedCluster[] {
    return Object.values(month.clusters);
  }

  /** The month's limit, which also raises the high-water mark of the scaled limit. */
  limitUsd(): number {
    const month = this.month();
    const { limit } = this.dependencies.preferences();
    const usd = monthlyLimitUsd(limit, this.countedClusters(month), month.highWaterUsd);

    if (limit.mode === "scaled" && usd > month.highWaterUsd) {
      month.highWaterUsd = usd;
    }

    return usd;
  }

  private reservedUsd() {
    return [...this.reserved].reduce((sum, { usd }) => sum + usd, 0);
  }

  /**
   * Asks to make a billed call. The scaled limit is computed with the cluster counted, as the call
   * would count it; the cluster is counted for good only when the call may go ahead.
   */
  reserve(
    estimatedUsd: number,
    cluster?: { id: string; name: string },
  ): { decision: BilledDecision; reservation?: CloudReservation } {
    const month = this.month();
    const { limit } = this.dependencies.preferences();
    const clusters = { ...month.clusters };

    if (cluster) {
      clusters[cluster.id] = this.clusterEntry(month, cluster);
    }

    const limitUsd = monthlyLimitUsd(limit, Object.values(clusters), month.highWaterUsd);
    const decision = decideBilledCall({
      mode: limit.mode,
      limitUsd,
      spentUsd: month.spentUsd,
      reservedUsd: this.reservedUsd(),
      estimateUsd: estimatedUsd,
    });

    if (!decision.allowed) {
      return { decision };
    }

    if (cluster) {
      month.clusters[cluster.id] = clusters[cluster.id];
      this.limitUsd();
    }

    const held = { usd: estimatedUsd };

    this.reserved.add(held);

    let settled = false;

    return {
      decision,
      reservation: {
        estimatedUsd,
        settle: (costUsd) => {
          if (settled) return;

          settled = true;
          this.reserved.delete(held);
          this.spend(costUsd, cluster);
        },
      },
    };
  }

  /** The cluster as the scaled limit counts it: with the most nodes seen for it this month. */
  private clusterEntry(month: CloudMonthUsage, cluster: { id: string; name: string }) {
    const known = month.clusters[cluster.id];

    return {
      name: cluster.name,
      nodes: Math.max(known?.nodes ?? 0, this.dependencies.nodesOf(cluster.id)),
      costUsd: known?.costUsd ?? 0,
    };
  }

  private spend(costUsd: number, cluster?: { id: string; name: string }) {
    const month = this.month();

    if (costUsd > 0) {
      month.spentUsd += costUsd;

      if (cluster) {
        const entry = this.clusterEntry(month, cluster);

        month.clusters[cluster.id] = { ...entry, costUsd: entry.costUsd + costUsd };
      }
    }

    this.notifyCrossed(month);
  }

  private notifyCrossed(month: CloudMonthUsage) {
    const limitUsd = this.limitUsd();
    const crossed = crossedThreshold(month.spentUsd, limitUsd);

    if (crossed === undefined || month.notified.includes(crossed)) {
      return;
    }

    month.notified = [...new Set([...month.notified, ...[0.8, 1].filter((each) => each <= crossed)])];

    const amounts = `${formatUsd(month.spentUsd)} of ${formatUsd(limitUsd)}`;

    this.dependencies.notify(
      crossed >= 1
        ? `Cloud reads: the monthly limit is reached, ${amounts}. Billed cloud reads stop until next month or a higher limit in Preferences → Cloud; free calls go on.`
        : `Cloud reads: ${Math.round(crossed * 100)}% of the monthly limit is used, ${amounts}.`,
      crossed >= 1 ? "error" : "info",
    );
  }

  /** Counts a call in the inventory and the live log; a refused call goes only to the log. */
  record(call: CloudCallRecord) {
    const month = this.month();

    this.recent.unshift(call);
    this.recent.length = Math.min(this.recent.length, recentCallsKept);

    if (call.result !== "refused") {
      const known = month.operations[call.operation];

      month.operations[call.operation] = {
        cloud: call.cloud,
        count: (known?.count ?? 0) + 1,
        lastCall: Math.max(known?.lastCall ?? 0, call.time),
        costUsd: (known?.costUsd ?? 0) + (call.costUsd ?? 0),
      };
      this.dirty = true;
      this.scheduleSave(call.billed);
    }

    this.schedulePublish();
  }

  private scheduleSave(now: boolean) {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }

    if (now) {
      void this.save();
    } else {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = undefined;
        void this.save();
      }, this.dependencies.saveDelayMs ?? 5_000);
    }
  }

  /** Writes the month when something was counted since the last write, one write at a time. */
  save(): Promise<void> {
    if (!this.dirty) {
      return this.saving;
    }

    this.dirty = false;

    const month = this.current;

    this.saving = this.saving
      .catch(() => {})
      .then(() => this.loading)
      .then(() => this.dependencies.store.save(month.month, month))
      .catch((error) => this.dependencies.logWarn(`[CLOUD]: could not write the cloud usage: ${String(error)}`));

    return this.saving;
  }

  private schedulePublish() {
    const interval = this.dependencies.publishIntervalMs ?? 1_000;

    if (this.publishTimer) {
      return;
    }

    const wait = Math.max(0, this.lastPublish + interval - this.dependencies.now());

    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      this.publish();
    }, wait);
  }

  publish() {
    this.lastPublish = this.dependencies.now();
    this.dependencies.publish(this.state());
  }

  state(): CloudUsageState {
    const month = this.month();
    const preferences = this.dependencies.preferences();
    const limitUsd = this.limitUsd();
    const clusters = this.countedClusters(month);

    return {
      month: month.month,
      spentUsd: month.spentUsd,
      limitUsd,
      limitText: describeLimit({ limit: preferences.limit, limitUsd, spentUsd: month.spentUsd, clusters }),
      countedClusters: clusters.length,
      countedNodes: clusters.reduce((sum, { nodes }) => sum + nodes, 0),
      inventory: Object.entries(month.operations)
        .map(([operation, row]) => ({ operation, ...row }))
        .sort((left, right) => right.lastCall - left.lastCall),
      recent: [...this.recent],
    };
  }
}
