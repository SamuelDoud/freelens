/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { limitAsync } from "es-toolkit";

/**
 * How many watches of a single namespace a cluster keeps open at once, over all its stores.
 * Chromium carries at most 256 requests at a time over the connection of a cluster's frame and
 * queues the rest until one of them ends, which a watch does not: the slots left are for the
 * cluster-wide watches and for the lists, which would otherwise wait behind the watches forever.
 */
export const namespaceWatchLimit = 100;

/** How long, at least, a namespace that gets no watch waits between two lists of it */
export const namespacePollIntervalMs = 30_000;

/**
 * How many lists of namespaces without a watch a cluster makes a second, at most: with many such
 * namespaces, each of them is listed less often.
 */
export const namespacePollsPerSecond = 10;

/** How many lists of namespaces without a watch run at once in a cluster */
export const namespacePollConcurrency = 4;

/**
 * The watches of single namespaces a cluster may open, for a user who may not watch a resource
 * in all namespaces with one request. A namespace that finds no watch left is listed again
 * periodically instead, so that what it shows stays current, only later.
 */
export interface NamespaceWatchBudget {
  /** Takes one watch. Returns the function that gives it back, or `undefined` when none is left. */
  acquire(): (() => void) | undefined;
  /** Counts a namespace kept current by lists until the returned function is called */
  addPolled(): () => void;
  /** Runs the list of a namespace without a watch, a few of them at a time */
  poll<T>(list: () => Promise<T>): Promise<T>;
  /** How long a namespace without a watch waits now between two lists of it */
  readonly pollIntervalMs: number;
}

export interface NamespaceWatchBudgetOptions {
  limit?: number;
  pollIntervalMs?: number;
  pollsPerSecond?: number;
  /** Told once the watches have all been taken, and again after they were free in between */
  onExhausted?: (limit: number) => void;
}

/** Hands out the function that ends something once, however often it is called */
const once = (end: () => void) => {
  let ended = false;

  return () => {
    if (!ended) {
      ended = true;
      end();
    }
  };
};

export const createNamespaceWatchBudget = ({
  limit = namespaceWatchLimit,
  pollIntervalMs = namespacePollIntervalMs,
  pollsPerSecond = namespacePollsPerSecond,
  onExhausted,
}: NamespaceWatchBudgetOptions = {}): NamespaceWatchBudget => {
  let watches = 0;
  let polled = 0;
  let exhausted = false;
  const runPoll = limitAsync((list: () => Promise<unknown>) => list(), namespacePollConcurrency);

  return {
    acquire: () => {
      if (watches >= limit) {
        if (!exhausted) {
          exhausted = true;
          onExhausted?.(limit);
        }

        return undefined;
      }

      watches += 1;

      return once(() => {
        watches -= 1;
        exhausted = false;
      });
    },
    addPolled: () => {
      polled += 1;

      return once(() => {
        polled -= 1;
      });
    },
    poll: (list) => runPoll(list) as Promise<Awaited<ReturnType<typeof list>>>,
    get pollIntervalMs() {
      return Math.max(pollIntervalMs, (polled * 1000) / pollsPerSecond);
    },
  };
};
