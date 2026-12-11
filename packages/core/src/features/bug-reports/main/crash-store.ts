/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CrashProcess, CrashStatus, CrashSummary } from "../common/report";

export const maxCrashes = 20;
export const maxRecentErrors = 5;
/** Crashes of one kind within this time are one, counted: a crash loop asks once. */
export const foldWindowMs = 10 * 60 * 1000;
/** A cluster frame that goes with the window it is in belongs to the window's crash. */
export const windowCascadeMs = 15 * 1000;
const maxLogLines = 200;
const maxLogLineLength = 500;
const maxRecentErrorLength = 8 * 1024;

export interface CrashInput {
  readonly process: CrashProcess;
  readonly reason: string;
  readonly exitCode: number | null;
  readonly uptimeSeconds?: number;
  readonly native?: boolean;
  readonly log?: readonly string[];
  readonly clusterId?: string;
}

export interface CrashStoreDependencies {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  now(): number;
  newId(): string;
}

const isCrash = (value: unknown): value is CrashSummary =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as CrashSummary).id === "string" &&
  typeof (value as CrashSummary).process === "string" &&
  typeof (value as CrashSummary).at === "string";

/**
 * The crashes of this installation, newest last, kept in a file so that a crash of the whole app
 * can be offered at the next start. Bounded: the oldest go first.
 */
export class CrashStore {
  private crashes: CrashSummary[] = [];
  private readonly recent: string[] = [];
  private loading?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: CrashStoreDependencies) {}

  private load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const parsed: unknown = JSON.parse((await this.dependencies.read()) ?? "[]");

        this.crashes = Array.isArray(parsed) ? parsed.filter(isCrash).slice(-maxCrashes) : [];
      } catch {
        this.crashes = [];
      }
    })();

    return this.loading;
  }

  private persist(): Promise<void> {
    const text = JSON.stringify(this.crashes);

    this.writing = this.writing.then(() => this.dependencies.write(text)).catch(() => {});

    return this.writing;
  }

  /** Records a crash; `isNew` is false when it folded into one already recorded. */
  async record(input: CrashInput): Promise<{ crash: CrashSummary; isNew: boolean }> {
    await this.load();

    const now = this.dependencies.now();
    const since = (crash: CrashSummary) => now - Date.parse(crash.at);
    const open = (crash: CrashSummary) => crash.status === "new" || crash.status === "offered";

    if (input.process === "cluster-frame") {
      const windowCrash = this.crashes.findLast(
        (crash) => crash.process === "window" && since(crash) < windowCascadeMs,
      );

      if (windowCrash) {
        return { crash: windowCrash, isNew: false };
      }
    }

    const index = this.crashes.findLastIndex(
      (crash) =>
        crash.process === input.process && crash.reason === input.reason && open(crash) && since(crash) < foldWindowMs,
    );

    if (index >= 0) {
      const folded: CrashSummary = {
        ...this.crashes[index],
        count: this.crashes[index].count + 1,
        at: new Date(now).toISOString(),
      };

      this.crashes[index] = folded;
      await this.persist();

      return { crash: folded, isNew: false };
    }

    const crash: CrashSummary = {
      id: this.dependencies.newId(),
      process: input.process,
      reason: input.reason,
      exitCode: input.exitCode,
      at: new Date(now).toISOString(),
      ...(input.uptimeSeconds === undefined ? {} : { uptimeSeconds: Math.round(input.uptimeSeconds) }),
      count: 1,
      ...(input.native === undefined ? {} : { native: input.native }),
      ...(input.log ? { log: input.log.slice(-maxLogLines).map((line) => line.slice(0, maxLogLineLength)) } : {}),
      ...(input.clusterId ? { clusterId: input.clusterId } : {}),
      status: "new",
    };

    this.crashes = [...this.crashes, crash].slice(-maxCrashes);
    await this.persist();

    return { crash, isNew: true };
  }

  /** The crashes not offered yet, now marked offered. */
  async takeNew(): Promise<CrashSummary[]> {
    await this.load();

    const fresh = this.crashes.filter((crash) => crash.status === "new");

    if (fresh.length) {
      this.crashes = this.crashes.map((crash) => (crash.status === "new" ? { ...crash, status: "offered" } : crash));
      await this.persist();
    }

    return fresh;
  }

  /** When the last crash was recorded, in epoch milliseconds, if any was */
  async lastRecordedAt(): Promise<number | undefined> {
    await this.load();

    const times = this.crashes.map((crash) => Date.parse(crash.at)).filter(Number.isFinite);

    return times.length ? Math.max(...times) : undefined;
  }

  async get(id: string): Promise<CrashSummary | undefined> {
    await this.load();

    return this.crashes.find((crash) => crash.id === id);
  }

  async setStatus(id: string, status: CrashStatus): Promise<void> {
    await this.load();

    if (this.crashes.some((crash) => crash.id === id)) {
      this.crashes = this.crashes.map((crash) => (crash.id === id ? { ...crash, status } : crash));
      await this.persist();
    }
  }

  /** An exception the main process survived, kept in memory for the next report. */
  addRecentError(text: string): void {
    this.recent.push(text.slice(0, maxRecentErrorLength));

    if (this.recent.length > maxRecentErrors) {
      this.recent.shift();
    }
  }

  get recentErrors(): readonly string[] {
    return this.recent;
  }
}
