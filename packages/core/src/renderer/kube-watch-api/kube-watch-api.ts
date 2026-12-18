/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { disposer, getOrInsert, isAbortError, noop, WrappedAbortController } from "@freelensapp/utilities";
import { once } from "es-toolkit";
import { compareShallow, reaction } from "mobx";

import type { Logger } from "@freelensapp/logger";
import type { Disposer } from "@freelensapp/utilities";

import type {
  KubeObjectStoreLoadAllParams,
  KubeObjectStoreSubscribeParams,
} from "../../common/k8s-api/kube-object.store";
import type { ClusterContext } from "../cluster-frame-context/cluster-frame-context";

// Kubernetes watch-api client
// API: https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams

/**
 * How long a store keeps its watches, and its items, after the last view
 * that subscribed to it has gone. A view that comes back within this time
 * finds the store as it was, kept up to date by its watches, without a list.
 */
export const storeLingerMs = 5 * 60 * 1000;

/**
 * What the stores that linger may hold between them, so that the views a
 * user has visited stay loaded without the cluster's lists and watches all
 * staying with them. When a store that joins them takes the total over any
 * of these, the one that has lingered longest is ended first (the one that
 * joined last is the most recently used), and ends through the same path as
 * a linger that ran out: its watches are aborted and the store is released.
 *
 * - kinds: how many stores linger at once;
 * - items: how many objects they hold in all, so that a huge kind is not
 *   kept (a store over the budget alone does not linger at all);
 * - watches: how many watch requests they keep open against the API server;
 *   a cluster-wide watch counts one, a store watched namespace by namespace
 *   one for each namespace.
 */
export const lingerBudget = {
  kinds: 16,
  items: 200_000,
  watches: 48,
} as const;

/**
 * How seldom a store that follows every namespace lists again because one went away: nothing tells
 * a namespace that was deleted from one that is only gone for a moment, and each removal costs a
 * list of every namespace that is left.
 */
export const removalReloadMs = 30_000;

interface SubscribeStoreParams {
  store: SubscribableStore;
  namespaces: string[] | undefined;
  followAllNamespaces?: boolean;
  onLoadFailure?: (err: any) => void;
  background?: boolean;
}

interface WatchStoreParams {
  store: SubscribableStore;
  namespaces?: string[];
  followAllNamespaces?: boolean;
  onLoadFailure?: (err: any) => void;
  background: boolean;
}

interface WatchCountDependencies {
  readonly logger: Logger;
}

class WatchCount {
  readonly #data = new Map<SubscribableStore, number>();

  constructor(private readonly dependencies: WatchCountDependencies) {}

  public inc(store: SubscribableStore): number {
    const newCount = getOrInsert(this.#data, store, 0) + 1;

    this.dependencies.logger.debug(`[KUBE-WATCH-API]: inc() count for ${store.api.apiBase} is now ${newCount}`);
    this.#data.set(store, newCount);

    return newCount;
  }

  public dec(store: SubscribableStore): number {
    const oldCount = this.#data.get(store);

    if (oldCount === undefined) {
      throw new Error(`Cannot dec count for store that has never been inc: ${store.api.kind}`);
    }

    const newCount = oldCount - 1;

    if (newCount < 0) {
      throw new Error(`Cannot dec count more times than it has been inc: ${store.api.kind}`);
    }

    this.dependencies.logger.debug(`[KUBE-WATCH-API]: dec() count for ${store.api.apiBase} is now ${newCount}`);
    this.#data.set(store, newCount);

    return newCount;
  }
}

export interface KubeWatchSubscribeStoreOptions {
  /**
   * The namespaces to watch
   * @default all selected namespaces
   */
  namespaces?: string[];

  /**
   * Watch every namespace of the cluster, whatever is selected, and follow the cluster as namespaces
   * come and go: one that appears is listed and watched on its own, and one that goes ends the
   * watch of all of them only once in a while. Without it, a change of the namespaces lists every
   * namespace again. Overrides `namespaces`.
   */
  followAllNamespaces?: boolean;

  /**
   * A function that is called when listing fails. If set then blocks errors
   * from rejecting promises
   */
  onLoadFailure?: (err: any) => void;

  /**
   * Whether nothing on screen needs the subscription, like the background checks. A store
   * watched namespace by namespace for such subscriptions alone lists its namespaces again
   * periodically instead, and leaves the cluster's watches of single namespaces to the lists on
   * screen; it watches them as soon as one of those subscribes too.
   */
  background?: boolean;
}

interface Dependencies {
  readonly clusterContext: ClusterContext;
  readonly logger: Logger;
}

export interface SubscribableStore {
  readonly api: {
    readonly isNamespaced: boolean;
    readonly apiBase: string;
    readonly kind: string;
    readonly apiVersionWithGroup?: string;
    /** The group and resource the cluster's permissions name it by */
    readonly apiGroup?: string;
    readonly apiResource?: string;
  };
  loadAll(opts?: KubeObjectStoreLoadAllParams): Promise<unknown>;
  subscribe(opts?: KubeObjectStoreSubscribeParams): Disposer;
  /**
   * Identifies the query the store lists and watches with. When it changes,
   * the store is loaded and watched again.
   */
  readonly listQueryKey?: string;
  /** Whether the last load of the store failed */
  readonly failedLoading?: boolean;
  /**
   * Frees the items of a store nobody is subscribed to any longer, once its
   * linger is over. A store may keep them, when they are too few to matter.
   */
  release?(): void;
  /** How many items the store holds, for the budget of the stores that linger */
  getTotalCount?(): number;

  /**
   * The errors of the last load, as `KubeObjectStore.loadErrors` has them.
   * Optional, for a store of an extension's own that predates it.
   */
  readonly loadErrors?: readonly Error[];
}

export type SubscribeStores = (stores: SubscribableStore[], opts?: KubeWatchSubscribeStoreOptions) => Disposer;

/** What `watchStore` hands back: the subscription's end, and its pause while lingering */
interface StoreWatch {
  dispose(): void;
  /** How many watch requests the subscription has started, or will when its load is done */
  watchCount(): number;
  /** Keeps the watches but stops reloading for changes of selection or query */
  pause(): void;
  /** Brings a paused watch up to date with what changed meanwhile */
  resume(): void;
  /** Watches again in the background or not, without listing again */
  setBackground(background: boolean): void;
}

interface WatchGroup {
  readonly controller: AbortController;
  readonly unsubscribe: ReturnType<typeof disposer>;
  /** How many watch requests the group's subscription opens */
  readonly watches: number;
  /** The namespaces the group watches: none for one watch of all of them, undefined for a cluster-scoped store */
  readonly watchNamespaces: string[] | undefined;
  /** Ends the store's subscription of the group, once its load is done */
  stopWatch?: () => void;
}

/** How many subscriptions of a watch there are, and how many of them are on screen */
interface Subscribers {
  all: number;
  onScreen: number;
}

export class KubeWatchApi {
  readonly #watch: WatchCount;
  readonly #sharedWatches = new Map<SubscribableStore, StoreWatch>();
  readonly #lingering = new Map<SubscribableStore, ReturnType<typeof setTimeout>>();
  readonly #ownedWatches = new Map<SubscribableStore, number>();
  /**
   * The watches of explicit namespaces, by store and by the set of namespaces:
   * subscriptions of the same namespaces share one load and one watch. Two
   * loads of one store would each replace the other's items as they stream in.
   */
  readonly #namespaceWatches = new Map<
    SubscribableStore,
    Map<
      string,
      {
        readonly watch: StoreWatch;
        readonly users: Subscribers;
        readonly listeners: Set<(err: any) => void>;
      }
    >
  >();
  // The subscriptions of each store's shared watch that are on screen
  readonly #onScreen = new Map<SubscribableStore, number>();
  // Who hears of a failed load of a store's shared watch: its present
  // subscriptions, not only the one that started the watch, which may be gone.
  readonly #failureListeners = new Map<SubscribableStore, Set<(err: any) => void>>();

  constructor(private readonly dependencies: Dependencies) {
    this.#watch = new WatchCount(this.dependencies);
  }

  private subscribeStore({
    store,
    namespaces,
    followAllNamespaces = false,
    onLoadFailure,
    background = false,
  }: SubscribeStoreParams): Disposer {
    if (namespaces || followAllNamespaces) {
      // A watch of the given namespaces belongs to the subscriptions of the same namespaces. The
      // first one starts it and the last one to be disposed ends it: no subscription's own
      // controller may.
      this.#ownedWatches.set(store, (this.#ownedWatches.get(store) ?? 0) + 1);

      const key = followAllNamespaces ? "\0every namespace" : [...new Set(namespaces)].sort().join("\n");
      const byNamespaces = getOrInsert(this.#namespaceWatches, store, new Map());
      const listener = onLoadFailure && ((err: any) => onLoadFailure(err));
      let shared = byNamespaces.get(key);

      if (!shared) {
        const listeners = new Set<(err: any) => void>();

        shared = {
          watch: this.watchStore({
            store,
            namespaces: followAllNamespaces ? undefined : namespaces,
            followAllNamespaces,
            background,
            onLoadFailure: (err) => listeners.forEach((each) => each(err)),
          }),
          users: { all: 0, onScreen: 0 },
          listeners,
        };
        byNamespaces.set(key, shared);
      }

      const entry = shared;

      entry.users.all += 1;

      if (!background && ++entry.users.onScreen === 1) {
        entry.watch.setBackground(false);
      }

      if (listener) {
        entry.listeners.add(listener);
      }

      return () => {
        if (listener) {
          entry.listeners.delete(listener);
        }

        entry.users.all -= 1;

        if (!background && --entry.users.onScreen === 0) {
          entry.watch.setBackground(true);
        }

        if (entry.users.all === 0) {
          entry.watch.dispose();
          byNamespaces.delete(key);

          if (byNamespaces.size === 0) {
            this.#namespaceWatches.delete(store);
          }
        }

        const remaining = (this.#ownedWatches.get(store) ?? 1) - 1;

        this.#ownedWatches.set(store, remaining);

        // The linger of the shared watch ended while this view still used the
        // items, so it is the last one to let them go.
        if (remaining === 0 && !this.#sharedWatches.has(store) && !this.#lingering.has(store)) {
          store.release?.();
        }
      };
    }

    // A watch of the selected namespaces is shared by every subscription of
    // the store. The first one starts it, and the last one to be disposed,
    // whichever that is, ends it; no subscription's own controller may.
    const listeners = getOrInsert(this.#failureListeners, store, new Set<(err: any) => void>());
    const listener = onLoadFailure && ((err: any) => onLoadFailure(err));

    if (listener) {
      listeners.add(listener);
    }

    const onScreen = background ? 0 : (this.#onScreen.get(store) ?? 0) + 1;

    if (!background) {
      this.#onScreen.set(store, onScreen);
    }

    if (this.#watch.inc(store) === 1) {
      const lingering = this.#lingering.get(store);

      if (lingering !== undefined) {
        // The watch of the last subscription is still running: take it over.
        clearTimeout(lingering);
        this.#lingering.delete(store);
        this.#sharedWatches.get(store)?.resume();
        this.#sharedWatches.get(store)?.setBackground(background);
      } else {
        this.#sharedWatches.set(
          store,
          this.watchStore({
            store,
            background,
            onLoadFailure: onLoadFailure && ((err) => listeners.forEach((each) => each(err))),
          }),
        );
      }
    } else if (onScreen === 1) {
      this.#sharedWatches.get(store)?.setBackground(false);
    }

    return () => {
      if (listener) {
        listeners.delete(listener);
      }

      const remainingOnScreen = background ? undefined : (this.#onScreen.get(store) ?? 1) - 1;

      if (remainingOnScreen !== undefined) {
        this.#onScreen.set(store, remainingOnScreen);
      }

      if (this.#watch.dec(store) === 0) {
        this.linger(store);
      } else if (remainingOnScreen === 0) {
        this.#sharedWatches.get(store)?.setBackground(true);
      }
    };
  }

  /**
   * Keeps the shared watch of a store that lost its last subscription, and
   * with it the items the watch keeps current, for `storeLingerMs`, so that
   * a view that returns in that time needs no list. Then it ends the watch
   * and lets the store free its items, unless a subscription of explicit
   * namespaces still uses them.
   */
  private linger(store: SubscribableStore) {
    // Nothing on screen needs it any longer
    this.#sharedWatches.get(store)?.pause();
    this.#sharedWatches.get(store)?.setBackground(true);

    this.#lingering.set(
      store,
      setTimeout(() => this.endLinger(store), storeLingerMs),
    );

    this.enforceLingerBudget();
  }

  /** Ends the watch of a lingering store and lets it free its items */
  private endLinger(store: SubscribableStore) {
    const timer = this.#lingering.get(store);

    if (timer === undefined) {
      return;
    }

    clearTimeout(timer);
    this.#lingering.delete(store);

    const watch = this.#sharedWatches.get(store);

    this.#sharedWatches.delete(store);
    watch?.dispose();

    if (!this.#ownedWatches.get(store)) {
      store.release?.();
    }
  }

  /** Ends the lingers that have the stores over `lingerBudget`, the longest first */
  private enforceLingerBudget() {
    let items = 0;
    let watches = 0;

    for (const store of this.#lingering.keys()) {
      items += store.getTotalCount?.() ?? 0;
      watches += this.#sharedWatches.get(store)?.watchCount() ?? 0;
    }

    // Map order is the order of joining: the least recently used come first.
    for (const store of [...this.#lingering.keys()]) {
      if (
        this.#lingering.size <= lingerBudget.kinds &&
        items <= lingerBudget.items &&
        watches <= lingerBudget.watches
      ) {
        return;
      }

      items -= store.getTotalCount?.() ?? 0;
      watches -= this.#sharedWatches.get(store)?.watchCount() ?? 0;
      console.debug(`[KUBE-WATCH-API]: ending the linger of ${store.api.apiBase}, the stores kept are over budget`);
      this.endLinger(store);
    }
  }

  /**
   * Loads the store and then watches it, for the given namespaces or, when
   * there are none, for the selected ones, following the selection.
   */
  private watchStore({
    store,
    namespaces,
    followAllNamespaces = false,
    onLoadFailure,
    background: startInBackground,
  }: WatchStoreParams): StoreWatch {
    const { clusterContext } = this.dependencies;
    const followsSelection = !namespaces && !followAllNamespaces;
    const wantedNamespaces = () =>
      followAllNamespaces ? clusterContext.allNamespaces : (namespaces ?? clusterContext.contextNamespaces);
    const isGlobalWatchEnabled = () =>
      clusterContext.isGlobalWatchEnabled(
        store.api.apiResource === undefined
          ? undefined
          : { group: store.api.apiGroup ?? "", apiName: store.api.apiResource },
      );
    // The loads and watches of the store, the first for the whole selection
    // and any later ones for the namespaces added to it.
    const groups: WatchGroup[] = [];
    let covered: { namespaces: string[]; all: boolean } | undefined;
    let queryKey = store.listQueryKey;
    let paused = false;
    let changedWhilePaused = false;
    let needsReload = false;
    let background = startInBackground;
    let lastRemovalReload = Number.NEGATIVE_INFINITY;
    let removalTimer: ReturnType<typeof setTimeout> | undefined;

    // The store's subscription of a group, which a change between background and on screen
    // replaces without aborting the group, and so without listing again.
    const subscribeGroup = (group: WatchGroup) => {
      group.stopWatch?.();

      const watchController = new WrappedAbortController(group.controller);

      store.subscribe({
        onLoadFailure,
        abortController: watchController,
        ...(group.watchNamespaces && { namespaces: group.watchNamespaces }),
        ...(background && { background }),
      });
      group.stopWatch = () => watchController.abort();
    };

    const loadThenSubscribe = async (loadNamespaces: string[], group: WatchGroup) => {
      const { controller, unsubscribe } = group;

      try {
        await store.loadAll({
          namespaces: loadNamespaces,
          reqInit: { signal: controller.signal },
          background: () => background,
          onLoadFailure:
            onLoadFailure &&
            ((error) => {
              needsReload = true;
              onLoadFailure(error);
            }),
        });

        // An aborted load resolves too: the subscription has been disposed,
        // or the namespaces changed and a newer load has taken over. Neither
        // wants a watch from this one.
        if (controller.signal.aborted) {
          return;
        }

        needsReload ||= store.failedLoading === true;
        subscribeGroup(group);
        unsubscribe.push(() => group.stopWatch?.());
      } catch (error) {
        needsReload = true;

        if (!isAbortError(error)) {
          this.log(new Error("Loading stores has failed", { cause: error }), {
            meta: { store, namespaces: loadNamespaces },
          });
        }
      }
    };

    /**
     * Starts a load and a watch of the given namespaces. We don't wait for
     * the load because we want to start reacting to namespace selection
     * changes ASAP
     */
    const startGroup = (loadNamespaces: string[]) => {
      // The watches are named, so that another group's or view's load in the
      // meantime cannot change which ones they are: the whole cluster by
      // one watch (an empty list) when that is permitted, else each namespace.
      const watchNamespaces =
        store.api.isNamespaced && loadNamespaces.length > 0
          ? clusterContext.isLoadingAll(loadNamespaces) && isGlobalWatchEnabled()
            ? []
            : loadNamespaces
          : undefined;

      const group: WatchGroup = {
        controller: new WrappedAbortController(),
        unsubscribe: disposer(),
        watches: watchNamespaces && watchNamespaces.length > 0 ? watchNamespaces.length : 1,
        watchNamespaces,
      };

      groups.push(group);
      loadThenSubscribe(loadNamespaces, group).catch(noop);
    };

    const reload = (reloadNamespaces: string[]) => {
      for (const { controller, unsubscribe } of groups.splice(0)) {
        controller.abort();
        unsubscribe();
      }

      needsReload = false;
      queryKey = store.listQueryKey;
      covered = {
        namespaces: reloadNamespaces.slice(),
        all: store.api.isNamespaced && clusterContext.isLoadingAll(reloadNamespaces),
      };
      startGroup(reloadNamespaces);
    };

    reload(wantedNamespaces());

    /**
     * Follows a change of the selection: namespaces added to it are loaded
     * and watched on their own, and the ones already watched go on, so that
     * only what is new is listed. Any other change loads and watches the
     * whole selection again.
     */
    const followSelection = () => {
      const selected = wantedNamespaces();
      const all = clusterContext.isLoadingAll(selected);

      // Only a cluster-wide watch reports a namespace created or deleted
      // meanwhile; without it every namespace is watched on its own.
      const clusterWide = isGlobalWatchEnabled();

      if (covered?.all && all && clusterWide) {
        return console.debug(
          `[KUBE-WATCH-API]: Not changing watch for ${store.api.apiBase} because a namespace was created or deleted but all namespaces are selected`,
        );
      }

      if (covered && !(covered.all && clusterWide) && !(all && clusterWide)) {
        const selectedSet = new Set(selected);
        const coveredSet = new Set(covered.namespaces);

        if (covered.namespaces.every((namespace) => selectedSet.has(namespace))) {
          const added = selected.filter((namespace) => !coveredSet.has(namespace));

          if (added.length > 0) {
            console.log(`[KUBE-WATCH-API]: adding namespaces to watch ${store.api.apiBase}`, added);
            covered.namespaces.push(...added);
            startGroup(added);
          }

          return;
        }
      }

      if (followAllNamespaces) {
        const wait = lastRemovalReload + removalReloadMs - Date.now();

        if (wait > 0) {
          removalTimer ??= setTimeout(() => {
            removalTimer = undefined;
            followSelection();
          }, wait);

          return;
        }

        lastRemovalReload = Date.now();
      }

      console.log(`[KUBE-WATCH-API]: changing watch ${store.api.apiBase}`, selected);
      reload(selected);
    };

    const onSelectionChange = () => {
      if (paused) {
        changedWhilePaused = true;
      } else {
        followSelection();
      }
    };

    // A store whose list query changes, such as the pods once completed ones
    // are hidden, lists and watches again with the new query.
    const cancelQueryReloading =
      store.listQueryKey !== undefined
        ? reaction(
            () => store.listQueryKey,
            () => {
              if (paused) {
                changedWhilePaused = true;

                return;
              }

              console.log(`[KUBE-WATCH-API]: list query of ${store.api.apiBase} changed, reloading`);
              reload(wantedNamespaces());
            },
          )
        : noop;

    const cancelFollowingAll =
      followAllNamespaces && store.api.isNamespaced
        ? reaction(
            // Note: must slice because reaction won't fire if it isn't there
            () => clusterContext.allNamespaces.slice(),
            () => (paused ? (changedWhilePaused = true) : followSelection()),
            { equals: compareShallow },
          )
        : noop;

    const cancelReloading =
      followsSelection && store.api.isNamespaced
        ? reaction(
            // Note: must slice because reaction won't fire if it isn't there
            () => [clusterContext.contextNamespaces.slice(), clusterContext.hasSelectedAll] as const,
            onSelectionChange,
            {
              equals: compareShallow,
            },
          )
        : noop; // don't watch namespaces if namespaces were provided

    return {
      watchCount: () => groups.reduce((sum, group) => sum + group.watches, 0),
      dispose: () => {
        cancelQueryReloading();
        cancelReloading();
        cancelFollowingAll();
        clearTimeout(removalTimer);

        for (const { controller, unsubscribe } of groups.splice(0)) {
          controller.abort();
          unsubscribe();
        }
      },
      pause: () => {
        paused = true;
      },
      resume: () => {
        paused = false;

        // A load that failed would be tried again by a view that returns
        // after the watch was ended; so it is by one that returns now.
        if (
          needsReload ||
          store.failedLoading ||
          (store.listQueryKey !== undefined && store.listQueryKey !== queryKey)
        ) {
          console.log(`[KUBE-WATCH-API]: loading ${store.api.apiBase} again`);
          reload(wantedNamespaces());
        } else if (changedWhilePaused) {
          followSelection();
        }

        changedWhilePaused = false;
      },
      setBackground: (next) => {
        if (next === background) {
          return;
        }

        background = next;

        // Only watches of single namespaces differ in the background, and only with a budget of them
        if (!clusterContext.namespaceWatchBudget) {
          return;
        }

        for (const group of groups) {
          // A group still loading subscribes as it is now once its load is done
          if (group.stopWatch && !group.controller.signal.aborted && group.watchNamespaces?.length) {
            subscribeGroup(group);
          }
        }
      },
    };
  }

  subscribeStores: SubscribeStores = (stores, { namespaces, followAllNamespaces, onLoadFailure, background } = {}) =>
    once(
      disposer(
        ...stores.map((store) =>
          this.subscribeStore({
            store,
            namespaces,
            followAllNamespaces,
            onLoadFailure,
            background,
          }),
        ),
      ),
    );

  protected log(message: any, meta: any) {
    const log = message instanceof Error ? this.dependencies.logger.error : this.dependencies.logger.debug;

    log("[KUBE-WATCH-API]:", message, {
      time: new Date().toLocaleString(),
      ...meta,
    });
  }
}
