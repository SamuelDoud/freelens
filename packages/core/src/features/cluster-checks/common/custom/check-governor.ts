/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CheckDefinition, CheckInputs } from "../finding";

/** What all the checks of the user together may take of one run; the rest wait for the next. */
export const customChecksBudgetMs = 1_500;
/** How many runs in a row a check may be stopped by its budget before it is paused. */
const stopsBeforePause = 2;
const firstPauseMs = 60_000;
const longestPauseMs = 30 * 60_000;

interface Entry {
  /** The check as written: a pause ends when its text changes */
  readonly text: string;
  stops: number;
  pausedUntil: number;
}

/**
 * Keeps the checks of the user from costing every run what they cost the last. A check that keeps
 * running over its budget is paused for a minute, then two, up to half an hour, and runs normally
 * again once it fits or its text changes; together they get a budget of time per run, and what
 * did not fit goes first in the next.
 */
export class CheckGovernor {
  private readonly entries = new Map<string, Entry>();
  private deferredBefore = new Set<string>();
  private deferred = new Set<string>();
  private spentMs = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  beginRun(): void {
    this.deferredBefore = this.deferred;
    this.deferred = new Set();
    this.spentMs = 0;
  }

  /** The checks in the order to run them: those that waited in the last run before the others. */
  order<Inputs extends CheckInputs>(checks: readonly CheckDefinition<Inputs>[]): CheckDefinition<Inputs>[] {
    if (!this.deferredBefore.size) {
      return [...checks];
    }

    return [
      ...checks.filter((check) => this.deferredBefore.has(check.id)),
      ...checks.filter((check) => !this.deferredBefore.has(check.id)),
    ];
  }

  /** Why the check does not run now, or undefined when it does. */
  hold(check: CheckDefinition<any>): string | undefined {
    if (!check.spec) {
      return undefined;
    }

    const entry = this.entries.get(check.id);

    if (entry && entry.text === JSON.stringify(check.spec) && entry.pausedUntil > this.now()) {
      return `paused: stopped ${entry.stops} runs in a row`;
    }

    if (this.spentMs > customChecksBudgetMs) {
      this.deferred.add(check.id);

      return "waits for the next run: the checks of the user used up the time of this one";
    }

    return undefined;
  }

  /** Notes how a check went, after it ran. */
  settle(check: CheckDefinition<any>, { ms, stopped }: { ms: number; stopped?: string }): void {
    if (!check.spec) {
      return;
    }

    this.spentMs += ms;

    if (stopped === undefined) {
      this.entries.delete(check.id);

      return;
    }

    const text = JSON.stringify(check.spec);
    const known = this.entries.get(check.id);
    const stops = known?.text === text ? known.stops + 1 : 1;
    const pause =
      stops >= stopsBeforePause ? Math.min(firstPauseMs * 2 ** (stops - stopsBeforePause), longestPauseMs) : 0;

    this.entries.set(check.id, { text, stops, pausedUntil: this.now() + pause });
  }
}
