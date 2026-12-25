/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { disposer, getOrInsert, isAbortError, noop, WrappedAbortController } from "@freelensapp/utilities";
import { once } from "es-toolkit";
import { compareShallow, createAtom, reaction } from "mobx";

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
 *   one for each namespace;
 * - namespaces: how many watches of one given namespace linger next to them,
 *   the ones that the details of an object leave behind. They are the first
 *   to go, as one namespace is the least to list again.
 */
export const lingerBudget = {
  kinds: 16,
  items: 200_000,
  watches: 48,
  namespaces: 16,
} as const;

/**
 * How long a subscription of given namespaces waits before it loads them itself, once the watch
 * that had them has gone: a view that closes together with that watch ends its own by then.
 */
export const takeOverDelayMs = 100;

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
  retryFailedLoad?: boolean;
}

interface WatchStoreParams {
  store: SubscribableStore;
  namespaces?: string[];
  followAllNamespaces?: boolean;
  onLoadFailure: (err: any) => void;
  /**
   * Whether anyone wants to hear of a failed load now. A load without anyone fails as a whole at the
   * first list that does, and leaves the store unloaded.
   */
  hasFailureListeners: () => boolean;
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

  /**
   * Whether to load the store again when the subscriptions this one joins have failed to load it.
   * Without it, only a subscription that starts the watch, or finds it lingering, does.
   */
  retryFailedLoad?: boolean;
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

  /** As `KubeObjectStore.isSubscriptionDead` */
  isSubscriptionDead?(abortController: AbortController): boolean;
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
  /** Loads the store again when its last load failed */
  retryFailedLoad(): void;
  /** Watches again in the background or not, without listing again */
  setBackground(background: boolean): void;
  /** Whether it has loaded these namespaces and keeps them current */
  covers(namespaces: readonly string[]): boolean;
}

interface WatchGroup {
  readonly controller: AbortController;
  readonly unsubscribe: ReturnType<typeof disposer>;
  /** How many watch requests the group's subscription opens */
  readonly watches: number;
  /** The namespaces the group watches: none for one watch of all of them, undefined for a cluster-scoped store */
  readonly watchNamespaces: string[] | undefined;
  /** Whether its load is done, with no namespace that failed */
  isLoaded: boolean;
  /** The controller of the store's subscription of the group, once its load is done */
  watchController?: AbortController;
}

/** How many subscriptions of a watch there are, and how many of them are on screen */
interface Subscribers {
  all: number;
  onScreen: number;
}

/** A watch of explicit namespaces, and the subscriptions that share it */
interface NamespaceWatch {
  readonly watch: StoreWatch;
  readonly users: Subscribers;
  readonly listeners: Set<(err: any) => void>;
  /** Ends the watch, and lets the store free its items when it was the last one */
  readonly end: () => void;
}

export class KubeWatchApi {
  readonly #watch: WatchCount;
  readonly #sharedWatches = new Map<SubscribableStore, StoreWatch>();
  readonly #lingering = new Map<SubscribableStore, ReturnType<typeof setTimeout>>();
  /**
   * The watches of explicit namespaces, by store and by the set of namespaces:
   * subscriptions of the same namespaces share one load and one watch. Two
   * loads of one store would each replace the other's items as they stream in.
   */
  readonly #namespaceWatches = new Map<SubscribableStore, Map<string, NamespaceWatch>>();
  // The watches of one namespace that linger, in the order in which they lost their last subscription
  readonly #lingeringNamespaces = new Map<
    NamespaceWatch,
    { readonly store: SubscribableStore; readonly timer: ReturnType<typeof setTimeout> }
  >();
  #isBudgetScheduled = false;
  // Changes with what `StoreWatch.covers` answers, for the subscriptions that wait for it
  readonly #coverage = createAtom("KubeWatchApi.coverage");
  // The subscriptions of each store's shared watch that are on screen
  readonly #onScreen = new Map<SubscribableStore, number>();
  // Who hears of a failed load of a store's shared watch: its present
  // subscriptions, not only the one that started the watch, which may be gone.
  // The value tells whether the subscription is on screen.
  readonly #failureListeners = new Map<SubscribableStore, Map<(err: any) => void, boolean>>();

  constructor(private readonly dependencies: Dependencies) {
    this.#watch = new WatchCount(this.dependencies);
  }

  private subscribeStore({
    store,
    namespaces,
    followAllNamespaces = false,
    onLoadFailure,
    background = false,
    retryFailedLoad = false,
  }: SubscribeStoreParams): Disposer {
    if (namespaces || followAllNamespaces) {
      // A watch of the given namespaces belongs to the subscriptions of the same namespaces. The
      // first one starts it, and it ends once the last one is disposed: no subscription's own
      // controller may end it.
      const key = followAllNamespaces ? "\0every namespace" : [...new Set(namespaces)].sort().join("\n");
      const byNamespaces = getOrInsert(this.#namespaceWatches, store, new Map<string, NamespaceWatch>());
      const listener = onLoadFailure && ((err: any) => onLoadFailure(err));
      const entry =
        byNamespaces.get(key) ??
        this.createNamespaceWatch({ store, namespaces, followAllNamespaces, background }, key, byNamespaces);
      const lingering = this.#lingeringNamespaces.get(entry);

      if (lingering) {
        // The watch of the last subscription is still running: take it over.
        clearTimeout(lingering.timer);
        this.#lingeringNamespaces.delete(entry);
        entry.watch.resume();
        entry.watch.setBackground(background);
      }

      if (retryFailedLoad) {
        entry.watch.retryFailedLoad();
      }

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

        const leftScreen = !background && --entry.users.onScreen === 0;

        if (entry.users.all > 0) {
          if (leftScreen) {
            entry.watch.setBackground(true);
          }
        } else if (!followAllNamespaces && namespaces?.length === 1 && entry.watch.watchCount() > 0) {
          this.lingerNamespace(store, entry);
        } else {
          entry.end();
        }
      };
    }

    // A watch of the selected namespaces is shared by every subscription of
    // the store. The first one starts it, and the last one to be disposed,
    // whichever that is, ends it; no subscription's own controller may.
    const listeners = getOrInsert(this.#failureListeners, store, new Map<(err: any) => void, boolean>());
    const listener = onLoadFailure && ((err: any) => onLoadFailure(err));

    if (listener) {
      listeners.set(listener, !background);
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
            onLoadFailure: (err) => [...listeners.keys()].forEach((each) => each(err)),
            // Asked for each load: the Cluster page starts the watch without a listener, and the nodes view that
            // takes it over has one
            hasFailureListeners: () => listener !== undefined || [...listeners.values()].some(Boolean),
          }),
        );
      }
    } else {
      if (onScreen === 1) {
        this.#sharedWatches.get(store)?.setBackground(false);
      }

      if (retryFailedLoad) {
        this.#sharedWatches.get(store)?.retryFailedLoad();
      }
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

  private createNamespaceWatch(
    params: Omit<WatchStoreParams, "onLoadFailure" | "hasFailureListeners">,
    key: string,
    byNamespaces: Map<string, NamespaceWatch>,
  ): NamespaceWatch {
    const { store, namespaces } = params;
    const listeners = new Set<(err: any) => void>();
    const reporting = {
      onLoadFailure: (err: any) => listeners.forEach((each) => each(err)),
      // What it can load of its namespaces is of use, whoever asks
      hasFailureListeners: () => true,
    };
    const watch =
      namespaces && !params.followAllNamespaces
        ? this.watchUnlessCovered({ ...params, namespaces, ...reporting })
        : this.watchStore({ ...params, ...reporting });
    const entry: NamespaceWatch = {
      watch,
      users: { all: 0, onScreen: 0 },
      listeners,
      end: () => {
        clearTimeout(this.#lingeringNamespaces.get(entry)?.timer);
        this.#lingeringNamespaces.delete(entry);
        watch.dispose();
        byNamespaces.delete(key);

        if (byNamespaces.size === 0) {
          this.#namespaceWatches.delete(store);

          // The linger of the shared watch ended while this one still used the
          // items, so it is the last one to let them go.
          if (!this.#sharedWatches.has(store)) {
            store.release?.();
          }
        }
      },
    };

    byNamespaces.set(key, entry);

    return entry;
  }

  /**
   * Watches the given namespaces, and loads them, only while no other watch of the store has them:
   * the pods in the details of an object are there already when the list of pods is, on screen or
   * lingering.
   */
  private watchUnlessCovered({
    background,
    ...params
  }: WatchStoreParams & { readonly namespaces: string[] }): StoreWatch {
    const { store, namespaces } = params;
    let own: StoreWatch | undefined;
    let isInBackground = background;
    const stopWaiting = reaction(
      () => {
        this.#coverage.reportObserved();

        return [
          this.#sharedWatches.get(store),
          ...[...(this.#namespaceWatches.get(store)?.values() ?? [])].map(({ watch }) => watch),
        ].some((watch) => watch?.covers(namespaces));
      },
      (isCovered, _, waiting) => {
        if (!isCovered) {
          waiting.dispose();
          own = this.watchStore({ ...params, background: isInBackground });
        }
      },
      { fireImmediately: true, delay: takeOverDelayMs },
    );

    return {
      dispose: () => {
        stopWaiting();
        own?.dispose();
      },
      watchCount: () => own?.watchCount() ?? 0,
      pause: () => own?.pause(),
      resume: () => own?.resume(),
      retryFailedLoad: () => own?.retryFailedLoad(),
      setBackground: (next) => {
        isInBackground = next;
        own?.setBackground(next);
      },
      covers: (wanted) => own?.covers(wanted) ?? false,
    };
  }

  /**
   * Keeps the watch of one namespace that lost its last subscription for `storeLingerMs`, as the
   * next object whose details are opened is often in the same namespace. It stays a watch: listing
   * the namespace now and then, as watches in the background do, would cost more than it saves.
   */
  private lingerNamespace(store: SubscribableStore, entry: NamespaceWatch) {
    entry.watch.pause();
    this.#lingeringNamespaces.set(entry, { store, timer: setTimeout(() => entry.end(), storeLingerMs) });
    this.scheduleLingerBudget();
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

    this.scheduleLingerBudget();
  }

  /**
   * Not at once: React unmounts a view and mounts the one that replaces it in one commit, and a
   * store over the budget goes on for the new view instead of being listed again.
   */
  private scheduleLingerBudget() {
    if (!this.#isBudgetScheduled) {
      this.#isBudgetScheduled = true;
      queueMicrotask(() => {
        this.#isBudgetScheduled = false;
        this.enforceLingerBudget();
      });
    }
  }

  /** Ends the watch of a lingering store and lets it free its items */
  private endLinger(store: SubscribableStore) {
    const timer = this.#lingering.get(store);

    if (timer === undefined) {
      return;
    }

    clearTimeout(timer);
    this.#lingering.delete(store);

    // Nobody uses these either, and they would keep the store from freeing its items
    for (const [entry, lingering] of [...this.#lingeringNamespaces]) {
      if (lingering.store === store) {
        entry.end();
      }
    }

    const watch = this.#sharedWatches.get(store);

    this.#sharedWatches.delete(store);
    watch?.dispose();

    if (!this.#namespaceWatches.has(store)) {
      store.release?.();
    }
  }

  /**
   * Ends the lingers that have the stores over `lingerBudget`, the longest first, and those of one
   * namespace before those of the stores
   */
  private enforceLingerBudget() {
    const itemsOf = new Map<SubscribableStore, number>();
    let items = 0;
    let watches = 0;

    for (const store of [
      ...this.#lingering.keys(),
      ...[...this.#lingeringNamespaces.values()].map((lingering) => lingering.store),
    ]) {
      if (!itemsOf.has(store)) {
        itemsOf.set(store, store.getTotalCount?.() ?? 0);
        items += itemsOf.get(store) ?? 0;
      }
    }

    for (const store of this.#lingering.keys()) {
      watches += this.#sharedWatches.get(store)?.watchCount() ?? 0;
    }

    const isOver = () =>
      this.#lingering.size > lingerBudget.kinds || items > lingerBudget.items || watches > lingerBudget.watches;
    const isHeld = (store: SubscribableStore) =>
      this.#lingering.has(store) || [...this.#lingeringNamespaces.values()].some((each) => each.store === store);
    const letItemsGo = (store: SubscribableStore) => {
      if (!isHeld(store)) {
        items -= itemsOf.get(store) ?? 0;
      }
    };

    // Map order is the order of joining: the least recently used come first.
    for (const [entry, { store }] of [...this.#lingeringNamespaces]) {
      if (this.#lingeringNamespaces.size <= lingerBudget.namespaces && items <= lingerBudget.items) {
        break;
      }

      entry.end();
      letItemsGo(store);
    }

    for (const store of [...this.#lingering.keys()]) {
      if (!isOver()) {
        return;
      }

      watches -= this.#sharedWatches.get(store)?.watchCount() ?? 0;
      console.debug(`[KUBE-WATCH-API]: ending the linger of ${store.api.apiBase}, the stores kept are over budget`);
      this.endLinger(store);
      letItemsGo(store);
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
    hasFailureListeners,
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
      group.watchController?.abort();

      const watchController = new WrappedAbortController(group.controller);

      store.subscribe({
        onLoadFailure,
        abortController: watchController,
        ...(group.watchNamespaces && { namespaces: group.watchNamespaces }),
        ...(background && { background }),
      });
      group.watchController = watchController;
    };

    const loadThenSubscribe = async (loadNamespaces: string[], group: WatchGroup) => {
      const { controller, unsubscribe } = group;
      const reportsFailures = hasFailureListeners();
      let hasFailed = false;

      try {
        await store.loadAll({
          namespaces: loadNamespaces,
          reqInit: { signal: controller.signal },
          background: () => background,
          // The one namespace of an object whose details are open: when its list fails, what the store holds of
          // it stays, for the lists that show it too, and the store does not count as loaded for it.
          ...(namespaces?.length === 1 && { keepOnFailure: true }),
          ...(reportsFailures && {
            onLoadFailure: (error) => {
              needsReload = true;
              hasFailed = true;
              onLoadFailure(error);
            },
          }),
        });

        // An aborted load resolves too: the subscription has been disposed,
        // or the namespaces changed and a newer load has taken over. Neither
        // wants a watch from this one.
        if (controller.signal.aborted) {
          return;
        }

        needsReload ||= store.failedLoading === true;

        // Someone who wants to hear of a failure, and see what did load, has joined during a load without.
        if (!reportsFailures && store.failedLoading && hasFailureListeners()) {
          return reload(wantedNamespaces());
        }

        subscribeGroup(group);
        unsubscribe.push(() => group.watchController?.abort());
        group.isLoaded = !hasFailed && !store.failedLoading;
        this.#coverage.reportChanged();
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
        isLoaded: false,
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
      this.#coverage.reportChanged();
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

    const isDead = ({ watchController }: WatchGroup) =>
      watchController !== undefined && store.isSubscriptionDead?.(watchController) === true;
    const hasFailed = () => needsReload || store.failedLoading === true || groups.some(isDead);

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

        this.#coverage.reportChanged();
      },
      pause: () => {
        paused = true;
      },
      resume: () => {
        paused = false;

        // A load that failed would be tried again by a view that returns
        // after the watch was ended; so it is by one that returns now.
        if (hasFailed() || (store.listQueryKey !== undefined && store.listQueryKey !== queryKey)) {
          console.log(`[KUBE-WATCH-API]: loading ${store.api.apiBase} again`);
          reload(wantedNamespaces());
        } else if (changedWhilePaused) {
          followSelection();
        }

        changedWhilePaused = false;
      },
      retryFailedLoad: () => {
        if (hasFailed()) {
          reload(wantedNamespaces());
        }
      },
      setBackground: (next) => {
        if (next === background) {
          return;
        }

        background = next;
        this.#coverage.reportChanged();

        // Only watches of single namespaces differ in the background, and only with a budget of them
        if (!clusterContext.namespaceWatchBudget) {
          return;
        }

        for (const group of groups) {
          // A group still loading subscribes as it is now once its load is done
          if (group.watchController && !group.controller.signal.aborted && group.watchNamespaces?.length) {
            subscribeGroup(group);
          }
        }
      },
      covers: (wanted) => {
        // Paused, it does not follow the query of the store
        if (store.listQueryKey !== queryKey) {
          return false;
        }

        const loaded = groups.filter((group) => group.isLoaded && !isDead(group));

        if (loaded.some(({ watchNamespaces }) => !watchNamespaces?.length)) {
          return true;
        }

        // In the background a single namespace is only listed now and then, not watched
        return (
          !(background && clusterContext.namespaceWatchBudget) &&
          wanted.every((namespace) => loaded.some(({ watchNamespaces }) => watchNamespaces?.includes(namespace)))
        );
      },
    };
  }

  subscribeStores: SubscribeStores = (
    stores,
    { namespaces, followAllNamespaces, onLoadFailure, background, retryFailedLoad } = {},
  ) =>
    once(
      disposer(
        ...stores.map((store) =>
          this.subscribeStore({
            store,
            namespaces,
            followAllNamespaces,
            onLoadFailure,
            background,
            retryFailedLoad,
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
