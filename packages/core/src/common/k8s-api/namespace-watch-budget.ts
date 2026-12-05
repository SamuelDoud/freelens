/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { limitAsync } from "es-toolkit";
import { observable, runInAction } from "mobx";

/**
 * How many watches of a single namespace a cluster keeps open at once, over all its stores.
 * Chromium carries at most 256 requests at a time over the connection of a cluster's frame and
 * queues the rest until one of them ends, which a watch does not: the slots left are for the
 * cluster-wide watches and for the lists, which would otherwise wait behind the watches forever.
 */
export const namespaceWatchLimit = 150;

/** How long, at least, a namespace that gets no watch waits between two lists of it */
export const namespacePollIntervalMs = 30_000;

/**
 * How many lists of namespaces without a watch a cluster makes a second, at most, for the lists on
 * screen and as many for the subscriptions in the background: with many such namespaces, each of
 * them is listed less often. The two are paced apart, so that the many namespaces of the
 * background checks do not slow down the lists on screen.
 */
export const namespacePollsPerSecond = 5;

/** How many lists of namespaces without a watch run at once in a cluster */
export const namespacePollConcurrency = 4;

/**
 * How fast the lists of the namespaces of one cluster start, all stores together: a user who may
 * list only their own namespaces makes one list of each kind in each of them. The lists for the
 * screen have the faster lane, and the lists of the background checks, which nobody waits for, the
 * slower; how long a store waits for its lists is how long they are queued behind others.
 */
export const namespaceListLanes = {
  onScreen: { perSecond: 25, burst: 50 },
  background: { perSecond: 10, burst: 20 },
} as const;

/** How many lists of namespaces are in flight at once in a cluster, the two lanes together */
export const namespaceListConcurrency = 16;

/**
 * The watches of single namespaces a cluster may open, for a user who may not watch a resource
 * in all namespaces with one request. A namespace that finds no watch left, or that only a
 * subscription in the background wants, is listed again periodically instead, so that what it
 * shows stays current, only later.
 */
export interface NamespaceWatchBudget {
  /** Takes one watch. Returns the function that gives it back, or `undefined` when none is left. */
  acquire(): (() => void) | undefined;
  /**
   * Counts a namespace kept current by lists, for the screen or in the background, until the
   * returned function is called
   */
  addPolled(background: boolean): () => void;
  /** Runs the list of a namespace without a watch, a few of them at a time, in the lane for the screen or the background */
  poll<T>(list: () => Promise<T>, background?: boolean): Promise<T>;
  /**
   * Runs one list of a namespace of a load that fans out over many, paced by the lane its load is in.
   * `background` is asked again whenever the list could start, so that a store that comes on screen
   * while it is loading moves to the faster lane.
   */
  list<T>(list: () => Promise<T>, background: () => boolean): Promise<T>;
  /** How long a namespace without a watch waits now between two lists of it; observable */
  pollIntervalMs(background: boolean): number;
  /** How many namespaces of all the stores are kept current by lists now; observable */
  polledCount(background: boolean): number;
}

export interface NamespaceWatchBudgetOptions {
  limit?: number;
  pollIntervalMs?: number;
  pollsPerSecond?: number;
  /** The clock of the lanes, for tests */
  now?: () => number;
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

interface Waiting {
  start: () => void;
}

interface ListGroup {
  readonly background: () => boolean;
  readonly waiting: Waiting[];
}

/** The lists of the namespaces of one cluster, paced by two token buckets and a limit of lists in flight. */
interface Lane {
  readonly perSecond: number;
  readonly burst: number;
  tokens: number;
  refilledAt: number;
}

const createListLanes = (now: () => number) => {
  const lanes: Record<"onScreen" | "background", Lane> = {
    onScreen: { ...namespaceListLanes.onScreen, tokens: namespaceListLanes.onScreen.burst, refilledAt: now() },
    background: { ...namespaceListLanes.background, tokens: namespaceListLanes.background.burst, refilledAt: now() },
  };
  // The waiting lists by the store load they belong to, so that the lane of a load can change while it waits
  const groups = new Map<() => boolean, ListGroup>();
  let inFlight = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turn = 0;
  let pumpScheduled = false;

  const refill = (lane: Lane) => {
    const at = now();

    lane.tokens = Math.min(lane.burst, lane.tokens + ((at - lane.refilledAt) / 1000) * lane.perSecond);
    lane.refilledAt = at;
  };
  const nextIn = (wanted: ListGroup[], lane: Lane) => {
    // Loads take turns, so that one store with many namespaces does not hold the others back
    const group = wanted[turn++ % wanted.length];

    return lane.tokens >= 1 ? group : undefined;
  };
  const pump = (): void => {
    clearTimeout(timer);
    timer = undefined;
    refill(lanes.onScreen);
    refill(lanes.background);

    while (inFlight < namespaceListConcurrency) {
      const live = [...groups.values()].filter((group) => group.waiting.length > 0);

      if (live.length === 0) {
        return;
      }

      const onScreen = live.filter((group) => !group.background());
      const background = live.filter((group) => group.background());
      const group =
        (onScreen.length > 0 ? nextIn(onScreen, lanes.onScreen) : undefined) ??
        (background.length > 0 ? nextIn(background, lanes.background) : undefined);

      if (!group) {
        // Nothing may start before a token has come: wake up for the first one
        const waitFor = [
          ...(onScreen.length > 0 ? [(1 - lanes.onScreen.tokens) / lanes.onScreen.perSecond] : []),
          ...(background.length > 0 ? [(1 - lanes.background.tokens) / lanes.background.perSecond] : []),
        ];

        timer = setTimeout(pump, Math.max(1, Math.ceil(Math.min(...waitFor) * 1000)));

        return;
      }

      (onScreen.includes(group) ? lanes.onScreen : lanes.background).tokens -= 1;
      inFlight += 1;
      group.waiting.shift()?.start();

      if (group.waiting.length === 0) {
        groups.delete(group.background);
      }
    }
  };

  // The lists of a load are queued together, and the first of them starts once all are: the lists
  // for the screen queued after those of the background still go first
  const schedulePump = () => {
    if (!pumpScheduled) {
      pumpScheduled = true;
      queueMicrotask(() => {
        pumpScheduled = false;
        pump();
      });
    }
  };

  return {
    run: <T>(list: () => Promise<T>, background: () => boolean): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        let group = groups.get(background);

        if (!group) {
          group = { background, waiting: [] };
          groups.set(background, group);
        }

        group.waiting.push({
          start: () => {
            list()
              .then(resolve, reject)
              .finally(() => {
                inFlight -= 1;
                pump();
              });
          },
        });
        schedulePump();
      }),
  };
};

export const createNamespaceWatchBudget = ({
  limit = namespaceWatchLimit,
  pollIntervalMs = namespacePollIntervalMs,
  pollsPerSecond = namespacePollsPerSecond,
  now = () => Date.now(),
  onExhausted,
}: NamespaceWatchBudgetOptions = {}): NamespaceWatchBudget => {
  const lanes = createListLanes(now);
  let watches = 0;
  const polled = { onScreen: observable.box(0), background: observable.box(0) };
  const countOf = (background: boolean) => (background ? polled.background : polled.onScreen);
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
    addPolled: (background) => {
      const count = countOf(background);

      runInAction(() => count.set(count.get() + 1));

      return once(() => runInAction(() => count.set(count.get() - 1)));
    },
    poll: (list, background = false) =>
      runPoll(() => lanes.run(list, () => background)) as Promise<Awaited<ReturnType<typeof list>>>,
    list: (list, background) => lanes.run(list, background),
    pollIntervalMs: (background) => Math.max(pollIntervalMs, (countOf(background).get() * 1000) / pollsPerSecond),
    polledCount: (background) => countOf(background).get(),
  };
};
