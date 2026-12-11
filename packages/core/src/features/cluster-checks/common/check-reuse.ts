/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { groupOf } from "./custom/custom-check";

import type { CheckRunStats } from "./all-checks";
import type { ResourceRef } from "./custom/custom-check";
import type { CheckDefinition, CheckInputs, Finding } from "./finding";

interface Remembered {
  /** The inputs the check read in the run it last ran, by key: a list's name, `now`, or the kind it asked `objectsOf` for. */
  readonly reads: ReadonlyMap<string, ResourceRef | undefined>;
  readonly found: Finding[];
  readonly stats: CheckRunStats;
  /** The last run whose inputs the result holds for: it ran in it, or was reused in it. */
  run: number;
}

const refKey = (ref: ResourceRef) => `objectsOf ${ref.apiVersion ? groupOf(ref.apiVersion) : "*"}/${ref.kind}`;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * Whether an input holds what it held: the same objects in the same order for a list, since a store
 * replaces an object that changes rather than changing it; the same members for a set; the same
 * values one level down for a plain object, which the inputs build afresh for each run.
 */
export const sameInput = (previous: unknown, current: unknown): boolean => {
  if (previous === current) return true;

  if (Array.isArray(previous) && Array.isArray(current)) {
    return previous.length === current.length && previous.every((item, index) => item === current[index]);
  }

  if (previous instanceof Set && current instanceof Set) {
    return previous.size === current.size && [...previous].every((item) => current.has(item));
  }

  if (isPlainObject(previous) && isPlainObject(current)) {
    const keys = Object.keys(previous);

    return (
      keys.length === Object.keys(current).length &&
      keys.every((key) => Object.hasOwn(current, key) && previous[key] === current[key])
    );
  }

  return false;
};

/**
 * Keeps the result of each built-in check, with the inputs it read, so that a run reuses it when
 * none of them changed since the run before. A check reads its inputs through a proxy that notes
 * them: one that ran over the pods only runs again when the pods change, not when a node's heartbeat
 * or the clock does, and one that never looked at `now` does not run again every minute.
 *
 * The built-in checks are pure functions of their inputs. The checks of the user always run: their
 * time budget can stop them before the end, which makes a result depend on more than the inputs.
 */
export class CheckReuse {
  private readonly remembered = new WeakMap<CheckDefinition<any>, Remembered>();
  private previous: CheckInputs | undefined;
  private current: CheckInputs | undefined;
  private run = 0;
  private readonly unchanged = new Map<string, boolean>();

  /** Starts a run over these inputs; the next `beginRun` compares its inputs with these. */
  beginRun(inputs: CheckInputs): void {
    this.previous = this.current;
    this.current = inputs;
    this.run += 1;
    this.unchanged.clear();
  }

  /** The result the check found last, when it may stand for this run. */
  reusable(check: CheckDefinition<any>): { found: Finding[]; stats: CheckRunStats } | undefined {
    const known = this.remembered.get(check);

    if (
      !known ||
      check.spec ||
      known.run !== this.run - 1 ||
      ![...known.reads].every(([key, ref]) => this.isUnchanged(key, ref))
    ) {
      return undefined;
    }

    known.run = this.run;

    return known;
  }

  /** Runs the check over the inputs of this run, noting what it reads. */
  track<Result extends { found: Finding[]; stats: CheckRunStats }>(
    check: CheckDefinition<any>,
    runOne: (inputs: CheckInputs) => Result,
  ): Result {
    const inputs = this.current;

    if (!inputs || check.spec) {
      return runOne(inputs as CheckInputs);
    }

    const reads = new Map<string, ResourceRef | undefined>();
    const objectsOf = inputs.objectsOf;
    const tracked = new Proxy(inputs, {
      get: (target, key, receiver) => {
        if (key === "objectsOf" && objectsOf) {
          return (ref: ResourceRef) => {
            reads.set(refKey(ref), ref);

            return objectsOf(ref);
          };
        }

        if (typeof key === "string") reads.set(key, undefined);

        return Reflect.get(target, key, receiver);
      },
      // A check that spreads or walks its inputs reads all of them.
      ownKeys: (target) => {
        for (const key of Reflect.ownKeys(target)) if (typeof key === "string") reads.set(key, undefined);

        return Reflect.ownKeys(target);
      },
    });
    const result = runOne(tracked);

    if (result.stats.stopped === undefined) {
      this.remembered.set(check, { reads, found: result.found, stats: result.stats, run: this.run });
    } else {
      this.remembered.delete(check);
    }

    return result;
  }

  private isUnchanged(key: string, ref: ResourceRef | undefined): boolean {
    let unchanged = this.unchanged.get(key);

    if (unchanged === undefined) {
      unchanged = this.compare(key, ref);
      this.unchanged.set(key, unchanged);
    }

    return unchanged;
  }

  private compare(key: string, ref: ResourceRef | undefined): boolean {
    const { previous, current } = this;

    if (!previous || !current) return false;

    if (ref) {
      return sameInput(previous.objectsOf?.(ref), current.objectsOf?.(ref));
    }

    return sameInput(previous[key as keyof CheckInputs], current[key as keyof CheckInputs]);
  }
}
