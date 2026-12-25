/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import assert from "node:assert";
import { parseKubeApi } from "@freelensapp/kube-api";
import { isKubeStatusData, KubeStatus } from "@freelensapp/kube-object";
import { isAbortError, noop, object, rejectPromiseBy, waitUntilDefined } from "@freelensapp/utilities";
import autoBind from "auto-bind";
import { limitAsync, throttle } from "es-toolkit";
import { action, computed, observable, observableRef, observe, reaction } from "mobx";
import { ItemStore } from "../item.store";
import { diffByIdentity, KeyedItemIndex } from "../keyed-item-index";
import { isForbidden } from "./is-forbidden";
import { ItemOrder } from "./item-order";
import { createItemsIndex } from "./items-index";

import type { FetchRequestInit as RequestInit } from "@freelensapp/json-api";
import type {
  DeleteOptions,
  IKubeWatchEvent,
  KubeApi,
  KubeApiListPage,
  KubeApiPatchType,
  KubeApiQueryParams,
  KubeApiWatchCallback,
} from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor, KubeObject } from "@freelensapp/kube-object";
import type { Logger } from "@freelensapp/logger";
import type { PartialDeep } from "@freelensapp/type-fest";
import type { Disposer } from "@freelensapp/utilities";

import type { Patch } from "rfc6902";

import type { ClusterContext } from "../../renderer/cluster-frame-context/cluster-frame-context";
import type { LoadingProgress } from "../item.store";
import type { KubeApiResourceDescriptor } from "../rbac";
import type { NamespaceWatchBudget } from "./namespace-watch-budget";
import type { WatchReconnect } from "./watch-reconnect";

/**
 * The maps behind `getById` and `getByPath`, which outlive the snapshots they
 * describe: each is brought to the next snapshot by what changed between the
 * two, so that a flush of a few objects does not read the key of every item of
 * a large store.
 */
class ItemLookupIndexes<K extends KubeObject> {
  readonly byId = new KeyedItemIndex<K>((item) => item.getId());
  readonly byPath = new KeyedItemIndex<K>((item) => item.selfLink);

  clear() {
    this.byId.clear();
    this.byPath.clear();
  }
}

/**
 * Answers `getById` and `getByPath` for one state of a store's items. The
 * first call of each kind scans like `Array.prototype.find`, so a single call
 * costs what it always did; from the second call on, a map is built and every
 * further call is a lookup. The map keeps the first of items that share a
 * key, as `find` does, and stays with the store: a later state of the items
 * brings it up to date from the difference, not from scratch.
 */
class ItemLookups<K extends KubeObject> {
  private idCalls = 0;
  private pathCalls = 0;

  constructor(
    private readonly snapshot: K[],
    private readonly indexes: ItemLookupIndexes<K>,
  ) {}

  getById(id: string): K | undefined {
    const { byId } = this.indexes;

    if (!byId.isBuilt && this.idCalls++ === 0) {
      return this.snapshot.find((item) => item.getId() === id);
    }

    byId.sync(this.snapshot, true);

    return byId.get(id)?.item;
  }

  getByPath(path: string): K | undefined {
    const { byPath } = this.indexes;

    if (!byPath.isBuilt && this.pathCalls++ === 0) {
      return this.snapshot.find((item) => item.selfLink === path);
    }

    byPath.sync(this.snapshot, true);

    return byPath.get(path)?.item;
  }
}

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;

  for (const member of a) {
    if (!b.has(member)) return false;
  }

  return true;
}

/**
 * `items.filter(keep)`, given `prevResult` as `prevItems.filter(keep)`, where
 * `keep` depends on an item alone. An item that stayed is in the result when
 * it was in the previous one, which the objects tell without reading them;
 * only the items that were added are asked. Undefined when the two lists
 * differ too much to compare that way.
 */
function refilterByDifference<K>(
  prevItems: readonly K[],
  prevResult: readonly K[],
  items: readonly K[],
  keep: (item: K) => boolean,
): K[] | undefined {
  const segments = diffByIdentity(prevItems, items, Math.max(64, items.length >> 2));

  if (!segments) return undefined;

  const result: K[] = [];
  let kept = 0;
  let position = 0;
  let prevPosition = 0;

  const passUnchanged = (to: number) => {
    for (; position < to; position += 1) {
      const item = items[position];

      if (prevResult[kept] === item) {
        result.push(item);
        kept += 1;
      }
    }
  };

  for (const { prevFrom, prevTo, nextFrom, nextTo } of segments) {
    passUnchanged(nextFrom);

    for (prevPosition = prevFrom; prevPosition < prevTo; prevPosition += 1) {
      if (prevResult[kept] === prevItems[prevPosition]) kept += 1;
    }

    for (position = nextFrom; position < nextTo; position += 1) {
      const item = items[position];

      if (keep(item)) result.push(item);
    }
  }

  passUnchanged(items.length);

  return result;
}

export type OnLoadFailure = (error: unknown) => void;

export interface KubeObjectStoreLoadingParams<K extends KubeObject = KubeObject> {
  namespaces: string[];
  reqInit?: RequestInit;

  /**
   * A function that is called when listing fails. If set then blocks errors
   * being rejected with
   */
  onLoadFailure?: OnLoadFailure;

  /**
   * A failed list is reported and rethrown, and the items the store holds are
   * left alone. For a list that refreshes what the store holds, such as the one
   * after a watch lost its version, where nothing listed is no news.
   */
  keepOnFailure?: boolean;

  /**
   * Called with the items received so far while a paginated list is still
   * streaming in, so that the caller can already show them. The items are
   * a snapshot; the completed load remains authoritative.
   */
  onProgress?: (items: K[]) => void;

  /**
   * Whether nothing on screen waits for this load, like the one of the background checks. The lists
   * of the namespaces of a load that fans out start at the rate of the lane of the load, which is
   * asked again as each one is due: a load that comes on screen meanwhile moves to the faster lane.
   * Without it a load is for the screen.
   */
  background?: () => boolean;
}

export interface KubeObjectStoreLoadAllParams {
  namespaces?: string[];
  merge?: boolean;
  reqInit?: RequestInit;

  /** See {@link KubeObjectStoreLoadingParams.keepOnFailure}. */
  keepOnFailure?: boolean;

  /** See {@link KubeObjectStoreLoadingParams.background}. */
  background?: () => boolean;

  /**
   * A function that is called when listing fails. If set then blocks errors
   * being rejected with
   */
  onLoadFailure?: OnLoadFailure;
}

export interface KubeObjectStoreSubscribeParams {
  /**
   * A function that is called when listing fails. If set then blocks errors
   * being rejected with
   */
  onLoadFailure?: OnLoadFailure;

  /**
   * An optional parent abort controller
   */
  abortController?: AbortController;

  /**
   * The namespaces to watch, for a store that was loaded for those and no
   * others in the meantime. Without it, the store watches the namespaces of
   * its latest load.
   */
  namespaces?: string[];

  /**
   * Whether nothing on screen needs the subscription, like the background checks: it takes no
   * watch of a single namespace from the cluster's budget, which is kept for the lists on screen,
   * and lists such a namespace again periodically instead.
   */
  background?: boolean;
}

export interface KubeObjectStoreSubscribeObjectParams extends KubeObjectStoreSubscribeParams {
  name: string;
  namespace?: string;

  /**
   * The resourceVersion of the object the caller already has. Watching from it
   * catches every change since that object was read.
   */
  resourceVersion?: string;
}

export interface MergeItemsOptions {
  merge?: boolean;
  updateStore?: boolean;
  sort?: boolean;
  filter?: boolean;
  namespaces: string[];
}

export interface StatusProvider<K> {
  getStatuses(items: K[]): Record<string, number>;
}

export interface KubeObjectStoreOptions {
  limit?: number;
  /** The most items kept after a watch event; unlimited when not set. */
  bufferSize?: number;

  /**
   * Chunk size for paginated list requests: items are fetched, parsed and
   * shown this many at a time instead of in one response.
   *
   * @default 500
   */
  pageSize?: number;

  /**
   * The largest page of a paginated list: each page asks for twice as many
   * items as the one before, from `pageSize` up to this many.
   *
   * @default 4000
   */
  maxPageSize?: number;
}

/** How long a load runs before its progress names the namespaces it waits on */
export const slowLoadMs = 10_000;

/**
 * How many items a store has to hold for `release` to free them. A smaller
 * store costs little to keep, and views that read it without subscribing
 * (a details panel, say) go on finding what they found before.
 */
export const releaseFromItemCount = 2000;

/** How many individually loaded objects `release` keeps, the latest ones */
export const releaseKeepsLoadedCount = 500;

/** The most namespaces a load's progress names when it waits on them */
const namedPendingNamespaces = 3;

const parseResourceVersion = (resourceVersion: string | undefined): bigint | undefined => {
  if (!resourceVersion) {
    return undefined;
  }

  try {
    return BigInt(resourceVersion);
  } catch {
    return undefined;
  }
};

/** A load of a store that is under way */
interface StoreLoad {
  /** The namespaces it was asked for */
  readonly namespaces: ReadonlySet<string>;
  readonly signal: AbortSignal | null | undefined;
  /** Whether a load that began later lists all that this one does, or the store was emptied: it shows nothing more */
  isReplaced: boolean;
  /** How far it is, once it is known to take a while */
  progress?: LoadingProgress;
  /** The version of each of its lists, by namespace, "" for the one of the whole cluster */
  readonly versions: Map<string, bigint>;
  /**
   * The namespaces that a load which began later has listed meanwhile, with the version of that list. What the store
   * holds of them is newer than what this load lists, as the namespace of an object whose details were opened is.
   */
  readonly listedSince: Map<string, bigint>;
}

/** The version a load has listed a namespace at */
const listedVersion = ({ versions }: StoreLoad, namespace: string) => versions.get(namespace) ?? versions.get("");

const isUnderWay = ({ isReplaced, signal }: StoreLoad) => !isReplaced && !signal?.aborted;

const isSubset = (part: ReadonlySet<string>, whole: ReadonlySet<string>) => {
  for (const member of part) {
    if (!whole.has(member)) return false;
  }

  return true;
};

export type KubeApiDataFrom<K extends KubeObject, A> =
  A extends KubeApi<K, infer D> ? (D extends KubeJsonApiDataFor<K> ? D : never) : never;

export type JsonPatch = Patch;

export interface KubeObjectStoreDependencies {
  readonly context: ClusterContext;
  readonly logger: Logger;

  /**
   * Decides when a failed watch starts again. Without it a failed watch
   * starts again after 5 seconds.
   */
  readonly watchReconnect?: WatchReconnect;
}

/**
 * User Timing for one store load, for profiling: the DevTools Performance
 * panel shows the measures, and `performance.getEntriesByType("measure")`
 * returns them. `kos first-items <apiBase>` ends when the first items reach
 * the store, `kos load <apiBase>` when the load is complete. Only the latest
 * measure of each name is kept, so a long session does not accumulate them.
 */
function startLoadTiming(apiBase: string, generation: number) {
  const perf = globalThis.performance;
  const startMark = `kos:${apiBase}#${generation}:start`;
  let firstItemsMeasured = false;

  const measure = (name: string) => {
    try {
      perf.clearMeasures(name);
      perf.measure(name, startMark);
    } catch {
      // The start mark is gone (cleared by a reset of the timeline); skip.
    }
  };

  perf?.mark(startMark);

  return {
    firstItems: () => {
      if (!perf || firstItemsMeasured) return;
      firstItemsMeasured = true;
      measure(`kos first-items ${apiBase}`);
    },
    complete: () => {
      if (perf) measure(`kos load ${apiBase}`);
    },
    dispose: () => perf?.clearMarks(startMark),
  };
}

export class KubeObjectStore<
  K extends KubeObject = KubeObject,
  A extends KubeApi<K, D> = KubeApi<K, KubeJsonApiDataFor<K>>,
  D extends KubeJsonApiDataFor<K> = KubeApiDataFrom<K, A>,
> extends ItemStore<K> {
  public readonly limit: number | undefined;
  public readonly bufferSize: number;
  public readonly pageSize: number;
  public readonly maxPageSize: number;

  /**
   * The namespaces that have been loaded, when the only loads that have completed were of fewer than
   * the selected ones, such as the one that the details of an object make: `isLoaded` is true, and
   * other namespaces are missing. A list of the selected namespaces ends it, and there are none then.
   * See `isFullyLoaded` and `isLoadedFor`. Not part of the extension API.
   */
  @observableRef accessor loadedPart: ReadonlySet<string> | undefined;

  private readonly loadedNamespaces = observable.box<string[]>();
  private readonly watchingController = new AbortController();
  // The loads under way, the oldest first. Those of different namespaces go on side by side: the
  // details of an object load its namespace while the list of all of them is still streaming in.
  private readonly loads = new Set<StoreLoad>();
  private latestLoad: StoreLoad | undefined;
  private loadCount = 0;
  // Bumped by every reset and release, and not by loads: a load that began
  // before one must not fill the emptied store when it ends, while loads
  // that merely overlap each merge their own namespaces.
  private emptiedCount = 0;
  // The watch events an all-namespaces load caught while it listed, for
  // loadAll to apply once it has merged the load's items.
  private loadReplay: { load: StoreLoad | undefined; events: IKubeWatchEvent<D>[] } | undefined;
  // The resourceVersion of what the store holds, per namespace ("" for a
  // cluster-wide list): set when a load completes, advanced by the events
  // and bookmarks the store's watches deliver. The API remembers one version
  // per namespace for everyone, which any other list of it moves on, so a
  // watch restarted from that could skip events, deletes among them.
  private readonly heldVersions = new Map<string, string>();
  // Ids of the objects asked for one by one with load(), oldest first. A
  // panel that shows such an object reads it from the store without
  // subscribing, so release() keeps them.
  private readonly individuallyLoaded = new Set<string>();
  // The array `trackItems` listens to and the number of writes it has seen.
  private trackedItems: unknown;
  private itemsWrites = 0;
  // The item of each id in `items`, kept between watch flushes for as long as
  // `itemsWrites` stays what it was when the flush stamped it, and whether
  // `items` is known to be in the order of `sortItems`.
  private flushIndex:
    | { writes: number; byUid: Map<string, K>; sorted: boolean | undefined; duplicates: boolean }
    | undefined;
  // The last list a load stored, see `mergeLoadedItemsIncrementally`.
  private publishedLoad:
    | {
        load: StoreLoad | undefined;
        writes: number;
        published: K[];
        items: K[];
        // The items of `published` that the load has not listed so far, by id
        unlisted: Map<string, K>;
        listedSince: number;
        merge: boolean;
        requested: string[];
        namespaces: Set<string>;
        everyItemHasNamespace: boolean;
      }
    | undefined;

  // What `loadErrors` returns, and the namespaces each of them is about.
  private readonly lastLoadErrors = observable.array<Error>([], { deep: false });
  private readonly loadErrorNamespaces = new WeakMap<Error, ReadonlySet<string>>();

  constructor(
    protected readonly dependencies: KubeObjectStoreDependencies,
    public readonly api: A,
    opts?: KubeObjectStoreOptions,
  ) {
    super();
    this.limit = opts?.limit;
    // No cap by default: a fixed cap silently drops the head of the sorted
    // list on clusters with more objects of one kind than the cap. Stores
    // that want a bound pass bufferSize explicitly.
    this.bufferSize = opts?.bufferSize ?? Infinity;
    this.pageSize = opts?.pageSize ?? 500;
    this.maxPageSize = Math.max(this.pageSize, opts?.maxPageSize ?? 4000);

    autoBind(this);
    this.bindWatchEventsUpdater();
  }

  // Lookups by id and self link run once per warning of the cluster overview, and from details, menus
  // and logs. They are also called outside reactions, where a plain computed would start over on every
  // call. It is replaced whenever `items` changes in any way, so readers re-run as before, and it is
  // only evaluated for a store that is looked up in at all.
  private readonly itemLookups = createItemsIndex(
    () => this.items,
    (items) => new ItemLookups<K>(items.slice(), this.lookupIndexes),
  );
  private readonly lookupIndexes = new ItemLookupIndexes<K>();

  // TODO: Circular dependency: KubeObjectStore -> ClusterFrameContext -> NamespaceStore -> KubeObjectStore
  get contextItems(): K[] {
    return this.itemsInContext.get();
  }

  // Not a plain computed: read outside a reaction, as the linger budget does, it would hold the items
  // of that moment until the next read, also after the store has let them go.
  private readonly itemsInContext = createItemsIndex(
    () => this.items,
    (items) => this.filterContextItems(items.slice()),
  );

  private filterContextItems(items: K[]): K[] {
    const namespaces = new Set(this.dependencies.context.contextNamespaces);
    const isInContext = (item: K) => {
      const itemNamespace = item.getNs();

      return !itemNamespace /* cluster-wide */ || namespaces.has(itemNamespace);
    };
    const last = this.lastContextItems;
    const result =
      (last && sameMembers(last.namespaces, namespaces)
        ? refilterByDifference(last.items, last.result, items, isInContext)
        : undefined) ?? items.filter(isInContext);

    this.lastContextItems = { namespaces, items, result };

    return result;
  }

  // What the last evaluation of `contextItems` saw and gave. The next one starts from it, and reads
  // the namespace of the items that changed instead of every item.
  private lastContextItems: { namespaces: Set<string>; items: K[]; result: K[] } | undefined;

  getTotalCount(): number {
    return this.contextItems.length;
  }

  /**
   * Identifies the query the store lists and watches with, so that a
   * subscription can load and watch again when it changes.
   */
  get listQueryKey(): string {
    return JSON.stringify(this.query);
  }

  /** The resource of the store, as the cluster's permissions name it */
  private get resource(): KubeApiResourceDescriptor {
    return { group: this.api.apiGroup, apiName: this.api.apiResource };
  }

  /**
   * The query a watch of this store sends: the list query without `limit`,
   * so that the watch delivers the same objects the list does.
   */
  protected get watchQuery(): KubeApiQueryParams {
    const { limit: _limit, ...query } = this.query;

    return query;
  }

  /**
   * The errors of the last load of the store, observable: one for each list
   * that failed, such as one namespace of several that the user may not read.
   * Each is an `Error` whose `cause` is what the request rejected with.
   *
   * A load replaces them when it starts, so a load that succeeds clears them,
   * and so does a change of the selected namespaces, which loads the store
   * again. A load of some of the selected namespaces replaces the errors of
   * those alone: the others are still missing. An aborted load, or one that a
   * newer load has replaced, adds none.
   * A failed list of a watch that lists again adds its error until a list
   * succeeds or the subscription of the watch ends.
   *
   * Unlike `failedLoading`, which a load reporting through `onLoadFailure`
   * leaves `false`, it holds the errors of every load: with `onLoadFailure`
   * each error the callback gets, without it the one error the load failed
   * with.
   */
  @computed get loadErrors(): readonly Error[] {
    return this.lastLoadErrors.slice();
  }

  @action
  private addLoadError(error: unknown, namespaces: ReadonlySet<string> = new Set()) {
    const loadError =
      error instanceof Error ? error : new Error(`Failed to load ${this.api.apiBase}`, { cause: error });

    if (!this.loadErrorNamespaces.has(loadError)) {
      this.loadErrorNamespaces.set(loadError, namespaces);
    }

    if (!this.lastLoadErrors.includes(loadError)) {
      this.lastLoadErrors.push(loadError);
    }
  }

  /** The errors that are about these namespaces and no other */
  private loadErrorsOf(namespaces: ReadonlySet<string>): Error[] {
    return this.lastLoadErrors.filter((error) =>
      isSubset(this.loadErrorNamespaces.get(error) ?? new Set(), namespaces),
    );
  }

  @action
  private removeLoadError(error: Error) {
    this.lastLoadErrors.remove(error);
  }

  get query(): KubeApiQueryParams {
    const { limit } = this;

    if (!limit) {
      return {};
    }

    return { limit };
  }

  getAllByNs(namespace: string | string[], strict = false): K[] {
    const namespaces = [namespace].flat();

    if (namespaces.length) {
      const wanted = new Set(namespaces);

      return this.items.filter((item) => {
        const itemNamespace = item.getNs();

        return itemNamespace != null && wanted.has(itemNamespace);
      });
    }

    if (!strict) {
      return this.items;
    }

    return [];
  }

  getById(id: string): K | undefined {
    return this.itemLookups.get().getById(id);
  }

  getByName(name: string, namespace?: string): K | undefined {
    return this.items.find((item) => item.getName() === name && (namespace ? item.getNs() === namespace : true));
  }

  getByOwnerReference(apiVersion: string | undefined, kind: string, name: string, namespace: string): K[] {
    return this.items.filter((item) => {
      const ownerRefs = item.getOwnerRefs();
      return (
        item.getNs() === namespace &&
        ownerRefs &&
        ownerRefs.some(
          (ref) => (!apiVersion || ref.apiVersion === apiVersion) && ref.kind === kind && ref.name === name,
        )
      );
    });
  }

  getByPath(path: string): K | undefined {
    return this.itemLookups.get().getByPath(path);
  }

  getByLabel(labels: string[] | Partial<Record<string, string>>): K[] {
    if (Array.isArray(labels)) {
      return this.items.filter((item: K) => {
        const itemLabels = item.getLabels();

        return labels.every((label) => itemLabels.includes(label));
      });
    } else {
      return this.items.filter((item: K) => {
        const itemLabels = item.metadata.labels || {};

        return object.entries(labels).every(([key, value]) => itemLabels[key] === value);
      });
    }
  }

  protected async loadItems({
    namespaces,
    reqInit,
    onLoadFailure,
    keepOnFailure,
    onProgress,
    background,
  }: KubeObjectStoreLoadingParams<K>): Promise<K[]> {
    const isLoadingAll = this.dependencies.context.isLoadingAll(namespaces);
    // A namespaced load spanning several namespaces fans out into one
    // paginated stream per namespace, unless it is an all-namespaces load
    // by a user who may list cluster-wide: that one is a single paginated
    // cluster-wide list. A cluster-scoped resource, or a load of at most
    // one namespace, keeps the single cluster-wide list as well.
    const loadClusterWide =
      !this.api.isNamespaced ||
      (isLoadingAll && (namespaces.length <= 1 || this.dependencies.context.isGlobalListEnabled(this.resource)));
    // A namespace known to refuse the list is left out: asking again only repeats the refusal,
    // and each repeat is a failure the views report and reload for.
    const listedNamespaces = loadClusterWide
      ? namespaces
      : namespaces.filter((namespace) => this.dependencies.context.mayList?.(this.resource, namespace) ?? true);
    const load = this.latestLoad;
    const tracker = this.createLoadProgressTracker(loadClusterWide ? [""] : listedNamespaces, load, onProgress);
    let loadWatch: Awaited<ReturnType<typeof this.startLoadWatch>> | undefined;

    try {
      if (loadClusterWide) {
        // Without the permission to watch cluster-wide, a cluster-wide list
        // is followed by a watch of each namespace.
        const watchNamespaces =
          this.api.isNamespaced &&
          namespaces.length > 1 &&
          !this.dependencies.context.isGlobalWatchEnabled(this.resource);

        if (this.api.isNamespaced) {
          this.loadedNamespaces.set(watchNamespaces ? namespaces : []);
        }

        const res = this.api.list(
          { reqInit, pageSize: this.pageSize, maxPageSize: this.maxPageSize, onPage: tracker.onPageFor("") },
          this.query,
        );

        try {
          const listed = (await res) ?? [];

          this.holdVersion("", tracker.streamVersion(""));
          this.holdNamespaceVersions(watchNamespaces, namespaces, tracker.streamVersion(""));

          return listed;
        } catch (error) {
          // An aborted request (e.g. the view unmounted before the list
          // arrived) is not a real failure -- let it propagate so the
          // abort-aware catch in `loadAll` can no-op on it instead of
          // surfacing a spurious "Failed to load" error and blanking the list.
          // The signal is checked too, for an error raised after the abort
          // that does not carry the AbortError name.
          if (!onLoadFailure || isAbortError(error) || reqInit?.signal?.aborted) {
            throw error;
          }

          const failure = new Error(`Failed to load ${this.api.apiBase}`, { cause: error });

          load?.versions.clear();
          onLoadFailure(failure);

          if (keepOnFailure) {
            throw failure;
          }

          // reset the store because we are loading all, so that nothing is displayed
          this.items.clear();
          this.selectedItemsIds.clear();

          return [];
        }
      }

      // Keep the all-namespaces marker empty so that subscribe() stays on
      // its single cluster-wide watch; the fan-out below points that
      // watch at the oldest namespace snapshot instead. Without the
      // permission to watch cluster-wide, every namespace is watched.
      const watchedClusterWide = isLoadingAll && this.dependencies.context.isGlobalWatchEnabled(this.resource);

      this.loadedNamespaces.set(watchedClusterWide ? [] : listedNamespaces);

      // The cluster-wide watch that follows an all-namespaces load starts
      // now, before the namespaces are listed, rather than from the oldest
      // of their snapshots once they all are. On a large cluster that
      // snapshot can be older than the history the API server keeps for
      // watches by the time the last namespace is listed: the watch was
      // refused as too old, and the store listed everything again, over
      // and over. Watched from now, no namespace has to be listed again.
      if (watchedClusterWide) {
        loadWatch = await this.startLoadWatch(reqInit?.signal);
      }

      // One paginated stream per namespace: every namespace pages in
      // independently and the tracker merges their pages into the
      // progressive snapshots. At most 16 streams are in flight at once,
      // so that a load spanning hundreds of namespaces does not open
      // hundreds of list requests per store.
      const listOne = async (namespace: string) =>
        this.api.list(
          {
            namespace,
            reqInit,
            pageSize: this.pageSize,
            maxPageSize: this.maxPageSize,
            onPage: tracker.onPageFor(namespace),
          },
          this.query,
        );
      // All the stores of a cluster share the rate of its lists, so that the stores together do not
      // start thousands at once; without a budget each load limits itself
      const budget = this.dependencies.context.namespaceWatchBudget;
      const listNamespace = budget
        ? (namespace: string) => budget.list(() => listOne(namespace), background ?? (() => false))
        : limitAsync(listOne, 16);
      const results = await Promise.allSettled(listedNamespaces.map((namespace) => listNamespace(namespace)));

      const caught =
        isLoadingAll && results.every((result) => result.status === "fulfilled")
          ? loadWatch?.finish(tracker.namespaceVersion)
          : undefined;

      if (caught) {
        // The watch that follows starts where this one is now.
        this.api.setResourceVersion("", caught.resourceVersion);
        this.holdVersion("", caught.resourceVersion);
        this.loadReplay = { load, events: caught.events };
      } else if (watchedClusterWide && results.every((result) => result.status === "fulfilled")) {
        // Without a watch started early, the pages left the cluster-wide ("") resourceVersion at whichever
        // namespace snapshot was parsed last. The cluster-wide watch must
        // start from the oldest snapshot instead: anything newer could
        // skip the events a lagging namespace has yet to tell it about,
        // while older events are replayed and deduplicated by the store.
        const oldestResourceVersion = tracker.oldestResourceVersion();

        if (oldestResourceVersion !== undefined) {
          this.api.setResourceVersion("", oldestResourceVersion);
        }

        this.holdVersion("", oldestResourceVersion);
      }

      if (!watchedClusterWide) {
        // Each namespace is watched from its own snapshot.
        results.forEach((result, index) => {
          this.holdVersion(
            listedNamespaces[index],
            result.status === "fulfilled" ? tracker.streamVersion(listedNamespaces[index]) : undefined,
          );
        });
      }

      const res: K[] = [];

      for (const [index, result] of results.entries()) {
        switch (result.status) {
          case "fulfilled":
            // Not push(...list): a namespace with more than ~120k objects
            // of one kind exceeds the argument limit of a call.
            for (const item of result.value ?? []) {
              res.push(item);
            }
            break;

          case "rejected":
            // See the cluster-scoped branch above: an aborted request must
            // propagate, not be reported through onLoadFailure.
            if (isAbortError(result.reason) || reqInit?.signal?.aborted) {
              throw result.reason;
            }

            if (isForbidden(result.reason)) {
              this.dependencies.context.noteForbidden?.(this.resource, listedNamespaces[index]);
            }

            if (onLoadFailure) {
              const failure = new Error(`Failed to load ${this.api.apiBase}`, { cause: result.reason });

              load?.versions.delete(listedNamespaces[index]);
              this.loadErrorNamespaces.set(failure, new Set([listedNamespaces[index]]));
              onLoadFailure(failure);

              if (keepOnFailure) {
                throw failure;
              }
            } else {
              // if onLoadFailure is not provided then preserve old behaviour
              throw result.reason;
            }
        }
      }

      return res;
    } finally {
      loadWatch?.stop();
      tracker.dispose();
    }
  }

  /**
   * Records the version a completed load leaves a namespace at, or forgets
   * it when the load could not tell, so that the watch falls back to the
   * version the API remembers.
   */
  private holdVersion(namespace: string, version: string | undefined) {
    if (version === undefined) {
      this.heldVersions.delete(namespace);
    } else {
      this.heldVersions.set(namespace, version);
    }
  }

  /** The namespaces a cluster-wide list is followed by a watch of each get the version it left. */
  private holdNamespaceVersions(watched: boolean, namespaces: string[], version: string | undefined) {
    if (watched) {
      for (const namespace of namespaces) {
        this.holdVersion(namespace, version);
      }
    }
  }

  /** Moves a namespace's held version forward to one a watch delivered. */
  private advanceHeldVersion(namespace: string, version: unknown) {
    if (typeof version !== "string" || !version) {
      return;
    }

    const held = parseResourceVersion(this.heldVersions.get(namespace));
    const next = parseResourceVersion(version);

    // Versions are opaque to a client, but a replayed (older) event must not
    // move a numeric one back.
    if (held === undefined || next === undefined || next > held) {
      this.heldVersions.set(namespace, version);
    }
  }

  private watchedVersion(namespace: string): string | undefined {
    return this.heldVersions.get(namespace) ?? this.api.getResourceVersion(namespace);
  }

  /**
   * Watches every namespace from the current resourceVersion while an
   * all-namespaces load lists them. `finish` ends the watch and returns the
   * events newer than the snapshot of their namespace's list, which the
   * listed items do not show yet, and the version the watch had reached.
   * It returns nothing when the watch could not start or failed, and the
   * load then points the watch at the oldest snapshot as before.
   */
  private async startLoadWatch(signal: AbortSignal | null | undefined) {
    try {
      // One item is enough for the version of the whole collection.
      await this.api.list({ reqInit: { signal } }, { ...this.query, limit: 1 });
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        throw error;
      }

      return undefined;
    }

    const startVersion = this.api.getResourceVersion("");
    let latest = parseResourceVersion(startVersion);

    if (startVersion === undefined || latest === undefined) {
      return undefined;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    const events: IKubeWatchEvent<D>[] = [];
    let latestRaw = startVersion;
    let failed = false;

    signal?.addEventListener("abort", abort, { once: true });

    const stop = () => {
      controller.abort();
      signal?.removeEventListener("abort", abort);
    };

    this.api.watch({
      namespace: "",
      abortController: controller,
      // No timeout: a watch that the timeout restarts would replay from
      // the start version.
      timeout: 0,
      query: { ...this.watchQuery, resourceVersion: startVersion },
      callback: (event, error) => {
        if (controller.signal.aborted) {
          return;
        }

        if (error || !event || event.type === "ERROR") {
          failed = true;
          stop();

          return;
        }

        const raw = event.object.metadata?.resourceVersion;
        const version = parseResourceVersion(raw);

        // Events come in version order, so an older one is a replay of a
        // restarted stream.
        if (raw === undefined || version === undefined || version <= latest!) {
          return;
        }

        latest = version;
        latestRaw = raw;
        events.push(event);
      },
      onBookmark: (raw) => {
        const version = parseResourceVersion(raw);

        if (version !== undefined && version > latest!) {
          latest = version;
          latestRaw = raw;
        }
      },
    });

    return {
      finish: (namespaceVersion: (namespace: string) => bigint | undefined) => {
        const watched = !failed && !controller.signal.aborted;

        stop();

        if (!watched) {
          return undefined;
        }

        return {
          resourceVersion: latestRaw,
          events: events.filter((event) => {
            if (event.type === "ERROR") {
              return false;
            }

            const listed = namespaceVersion(event.object.metadata?.namespace ?? "");

            // A namespace the load did not list, such as one created
            // meanwhile, takes every event.
            return listed === undefined || parseResourceVersion(event.object.metadata?.resourceVersion)! > listed;
          }),
        };
      },
      stop,
    };
  }

  /**
   * Tracks the pages of one paginated load: publishes snapshots of the
   * items received so far (at most every 250ms, the first page at once) so
   * views fill in while the rest streams in, and keeps `loadingProgress`
   * current once the load is known to span more than one page. A snapshot
   * is never published once a newer load of the same namespaces (or a reset)
   * has superseded this one.
   */
  private createLoadProgressTracker(
    streamNames: string[],
    load: StoreLoad | undefined,
    onProgress: KubeObjectStoreLoadingParams<K>["onProgress"],
  ) {
    const publishIntervalMs = 250;
    const streamCount = streamNames.length;
    const fannedOut = streamCount > 1;
    let accumulated: K[] = [];
    // What each stream contributed, to take it back when its list starts over.
    const streamItems = new Map<string, K[]>();
    const streams = new Map<
      string,
      { loaded: number; remainingItemCount?: number; pages: number; resourceVersion?: string; done: boolean }
    >();
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPublishedAt = 0;
    let slow = false;

    const publish = () => {
      publishTimer = undefined;

      if (load && !isUnderWay(load)) {
        return;
      }

      lastPublishedAt = Date.now();
      onProgress?.([...accumulated]);
    };

    const schedulePublish = () => {
      if (!onProgress || publishTimer !== undefined) {
        return;
      }

      const sinceLastPublish = Date.now() - lastPublishedAt;

      if (sinceLastPublish >= publishIntervalMs) {
        publish();
      } else {
        publishTimer = setTimeout(publish, publishIntervalMs - sinceLastPublish);
      }
    };

    const reportProgress = () => {
      if (!load || !isUnderWay(load)) {
        return;
      }

      const reported = [...streams.values()];
      const moreIsComing = reported.some((stream) => stream.pages > 1 || (stream.remainingItemCount ?? 0) > 0);

      // A load of several namespaces reports how many are done, even when
      // each of them fits in one page.
      if (!moreIsComing && !fannedOut) {
        return;
      }

      const total =
        reported.length === streamCount && reported.every((stream) => stream.remainingItemCount !== undefined)
          ? reported.reduce((sum, stream) => sum + stream.loaded + (stream.remainingItemCount ?? 0), 0)
          : undefined;

      if (!fannedOut) {
        load.progress = { loaded: accumulated.length, total };
        this.showLoadingProgress();

        return;
      }

      const done = reported.filter((stream) => stream.done).length;
      const pending = streamCount - done;

      load.progress = {
        loaded: accumulated.length,
        total,
        namespaces: {
          done,
          total: streamCount,
          waitingOn:
            slow && pending <= namedPendingNamespaces ? streamNames.filter((name) => !streams.get(name)?.done) : [],
        },
      };
      this.showLoadingProgress();
    };

    const slowTimer = fannedOut
      ? setTimeout(() => {
          slow = true;
          reportProgress();
        }, slowLoadMs)
      : undefined;

    return {
      onPageFor:
        (stream: string) =>
        (page: KubeApiListPage<K>): void => {
          const previous = streams.get(stream);
          const contributed = streamItems.get(stream) ?? [];

          // A later page always raises `loaded`; a first page of the whole
          // list in its place means the list started over (its continue
          // token expired), and the items it already gave are given again.
          if (previous && previous.loaded > 0 && page.loaded <= previous.loaded && page.items.length === page.loaded) {
            const again = new Set(contributed);

            accumulated = accumulated.filter((item) => !again.has(item));
            contributed.length = 0;
          }

          for (const item of page.items) {
            accumulated.push(item);
            contributed.push(item);
          }

          streamItems.set(stream, contributed);

          streams.set(stream, {
            loaded: page.loaded,
            remainingItemCount: page.remainingItemCount,
            pages: (previous?.pages ?? 0) + 1,
            resourceVersion: page.resourceVersion ?? previous?.resourceVersion,
            done: page.done,
          });

          const version = parseResourceVersion(page.resourceVersion);

          if (version !== undefined) {
            load?.versions.set(stream, version);
          }

          reportProgress();
          schedulePublish();
        },
      // The oldest snapshot among the streams, for pointing a cluster-wide
      // watch at a version no namespace snapshot is behind. Only known
      // once every stream reported a (numeric, as etcd versions are)
      // resourceVersion; anything else keeps the version the pages set.
      oldestResourceVersion: (): string | undefined => {
        if (streams.size !== streamCount) {
          return undefined;
        }

        let oldest: { raw: string; value: bigint } | undefined;

        for (const stream of streams.values()) {
          if (stream.resourceVersion === undefined) {
            return undefined;
          }

          let value: bigint;

          try {
            value = BigInt(stream.resourceVersion);
          } catch {
            return undefined;
          }

          if (!oldest || value < oldest.value) {
            oldest = { raw: stream.resourceVersion, value };
          }
        }

        return oldest?.raw;
      },
      // The snapshot of a stream, as the API server gave it, once its list is done.
      streamVersion: (stream: string): string | undefined => {
        const state = streams.get(stream);

        return state?.done ? state.resourceVersion : undefined;
      },
      // The snapshot a namespace was listed at, once its list is done.
      namespaceVersion: (namespace: string): bigint | undefined => {
        const stream = streams.get(namespace);

        return stream?.done ? parseResourceVersion(stream.resourceVersion) : undefined;
      },
      dispose: () => {
        clearTimeout(slowTimer);

        if (publishTimer !== undefined) {
          clearTimeout(publishTimer);
          publishTimer = undefined;
        }
      },
    };
  }

  protected filterItemsOnLoad(items: K[]) {
    return items;
  }

  /** What the store keeps of its items after a watch flush; a store that bounds its items overrides it. */
  protected limitWatchedItems(items: K[]): K[] {
    return items;
  }

  /**
   * How many namespaces of the cluster, over all its stores, are kept current by lists on screen
   * instead of watches, and how long each waits for its next list. Undefined when none is.
   */
  get listedNamespaces(): { count: number; intervalMs: number } | undefined {
    const budget = this.dependencies.context.namespaceWatchBudget;
    const count = budget?.polledCount(false) ?? 0;

    return budget && count > 0 ? { count, intervalMs: budget.pollIntervalMs(false) } : undefined;
  }

  @action
  async loadAll({
    namespaces,
    merge = true,
    reqInit,
    onLoadFailure,
    keepOnFailure,
    background,
  }: KubeObjectStoreLoadAllParams = {}): Promise<undefined | K[]> {
    namespaces ??= this.dependencies.context.contextNamespaces;
    this.isLoading = true;
    const load = this.beginLoad(namespaces, reqInit?.signal);
    const emptiedCount = this.emptiedCount;
    const timing = startLoadTiming(this.api.apiBase, ++this.loadCount);
    // Asked now: a namespace that appears during the load is loaded on its own
    const coversSelection = this.coversSelection(namespaces);

    if (coversSelection) {
      this.lastLoadErrors.clear();
    } else {
      this.loadErrorsOf(load.namespaces).forEach((error) => this.removeLoadError(error));
    }

    // Only when given: without a callback, loadItems throws on a failed list.
    const reportLoadFailure =
      onLoadFailure &&
      ((error: unknown) => {
        if (isUnderWay(load)) {
          this.addLoadError(error, load.namespaces);
        }

        onLoadFailure(error);
      });

    try {
      const items = await this.loadItems({
        namespaces,
        reqInit,
        onLoadFailure: reportLoadFailure,
        keepOnFailure,
        background,
        // Show the items received so far while the rest is still streaming
        // in; the merge of the completed load below remains authoritative.
        // A load in the background is shown by nothing, so its items are
        // stored once, complete, rather than every page; one that comes on
        // screen meanwhile publishes its next pages.
        onProgress: (snapshot) => {
          if (background?.()) {
            return;
          }

          this.mergeLoadedItems(snapshot, merge, namespaces, load, false);
          timing.firstItems();
        },
      });

      if (emptiedCount !== this.emptiedCount) {
        return undefined;
      }

      this.mergeLoadedItems(items, merge, namespaces, load);
      this.noteListed(load);

      const replay = this.loadReplay;

      this.loadReplay = undefined;

      if (replay?.load === load && replay.events.length) {
        // What changed while the namespaces were listed.
        this.eventsBuffer.push(...replay.events);
        this.updateFromEventsBuffer();
      }

      timing.firstItems();
      timing.complete();

      if (coversSelection) {
        this.loadedPart = undefined;
      } else if (!this.isLoaded || this.loadedPart) {
        this.loadedPart = new Set([...(this.loadedPart ?? []), ...namespaces]);
      }

      this.isLoaded = true;
      this.failedLoading = false;

      return items;
    } catch (error) {
      // A load aborted via its `reqInit.signal` (e.g. the view unmounted before
      // the list arrived, which happens on essentially every view under
      // `React.StrictMode`) is not a real failure. Nothing is waiting on the
      // result, so bail out without logging, resetting, or flipping
      // `failedLoading` — otherwise a late abort from an unmounted view could
      // wipe items freshly loaded by a remounted one.
      if (isAbortError(error) || reqInit?.signal?.aborted) {
        return undefined;
      }

      console.warn("[KubeObjectStore] loadAll failed", this.api.apiBase, error);

      // With keepOnFailure, the error of a failed list is the one reportLoadFailure has added already.
      if (isUnderWay(load) && !this.lastLoadErrors.includes(error as Error)) {
        this.addLoadError(new Error(`Failed to load ${this.api.apiBase}`, { cause: error }), load.namespaces);
      }

      if (!keepOnFailure) {
        this.resetOnError(error);
      }

      // A load of one namespace leaves a loaded store as it is: what reads all of it can go on.
      if (!keepOnFailure || !this.isLoaded || coversSelection) {
        this.failedLoading = true;
      }
    } finally {
      timing.dispose();
      this.loads.delete(load);
      this.isLoading = [...this.loads].some(isUnderWay);
      this.showLoadingProgress();

      // Of use between the pages of a load only
      if (this.publishedLoad?.load === load) {
        this.publishedLoad = undefined;
      }
    }

    return undefined;
  }

  private beginLoad(namespaces: string[], signal: AbortSignal | null | undefined): StoreLoad {
    const load: StoreLoad = {
      namespaces: new Set(namespaces),
      signal,
      isReplaced: false,
      versions: new Map(),
      listedSince: new Map(),
    };

    for (const older of this.loads) {
      older.isReplaced ||= isSubset(older.namespaces, load.namespaces);
    }

    this.loads.add(load);
    this.latestLoad = load;

    return load;
  }

  /** Tells the loads that began before this one, and go on, which namespaces the store now holds from a newer list. */
  private noteListed(load: StoreLoad) {
    for (const older of this.loads) {
      if (older === load) {
        break;
      }

      for (const namespace of load.namespaces) {
        const version = listedVersion(load, namespace);

        if (version !== undefined) {
          older.listedSince.set(namespace, version);
        }
      }
    }
  }

  /** Shows how far the latest load is, leaving out those of namespaces that another load lists too. */
  private showLoadingProgress() {
    const loads = [...this.loads].filter(isUnderWay);

    this.loadingProgress = loads.findLast(
      (load) => !loads.some((other) => other !== load && isSubset(load.namespaces, other.namespaces)),
    )?.progress;
  }

  /** What a load under way still lists or shows must not come back into a store that has been emptied. */
  private replaceLoads() {
    for (const load of this.loads) {
      load.isReplaced = true;
    }
  }

  private coversSelection(namespaces: string[]): boolean {
    if (!this.api.isNamespaced) {
      return true;
    }

    const { allNamespaces, contextNamespaces } = this.dependencies.context;
    const covered = new Set(namespaces);

    // All of them count too: a selected namespace may be gone from the cluster
    return [contextNamespaces, allNamespaces].some((names) => names.every((name) => covered.has(name)));
  }

  @action
  async reloadAll(opts: { force?: boolean; namespaces?: string[]; merge?: boolean } = {}): Promise<undefined | K[]> {
    const { force = false, ...loadingOptions } = opts;

    if (this.isLoading || (this.isLoaded && !force)) {
      return undefined;
    }

    return this.loadAll(loadingOptions);
  }

  /**
   * Merges the result of a load, replacing the stored items of every
   * namespace the load covered. The covered namespaces are the requested
   * ones plus any the loaded items belong to: a cluster-wide load is
   * requested without naming its namespaces, and merging its (cumulative,
   * in the progressive case) items against only the requested list would
   * keep the previously loaded copies next to the fresh ones.
   *
   * Until the load is complete, the items that it has not listed yet stay:
   * a load that is aborted, or fails, must not leave the store without them.
   * What a load that began later has listed meanwhile stays in any case.
   */
  private mergeLoadedItems(items: K[], merge: boolean, namespaces: string[], load?: StoreLoad, isComplete = true): K[] {
    const incremental = this.mergeLoadedItemsIncrementally(items, merge, namespaces, load, isComplete);

    if (incremental) {
      return incremental;
    }

    const loadedNamespaces = new Set(namespaces);
    let everyItemHasNamespace = true;

    for (const item of items) {
      const namespace = item.getNs();

      if (namespace) {
        loadedNamespaces.add(namespace);
      } else {
        everyItemHasNamespace = false;
      }
    }

    const listed = load?.listedSince.size ? items.filter((item) => !this.isListedSince(load, item)) : items;
    const unlisted = new Map<string, K>();

    if (!isComplete || load?.listedSince.size) {
      const listedIds = new Set(listed.map((item) => item.getId()));

      for (const item of this.items.slice()) {
        if (
          !listedIds.has(item.getId()) &&
          (!merge || !this.api.isNamespaced || loadedNamespaces.has(item.getNs() as string)) &&
          (!isComplete || this.isListedSince(load, item))
        ) {
          unlisted.set(item.getId(), item);
        }
      }
    }

    this.dropItemCaches();

    const merged = this.mergeItems(unlisted.size ? [...listed, ...unlisted.values()] : listed, {
      merge,
      namespaces: [...loadedNamespaces],
    });

    // What the next publish of this load can build on: the list just stored
    // and the items it was made of. Only the stock merge is known to make
    // exactly that list from those items.
    this.publishedLoad = this.hasStockMerge()
      ? {
          load,
          writes: this.trackItems(),
          published: merged,
          items,
          unlisted,
          listedSince: load?.listedSince.size ?? 0,
          merge,
          requested: namespaces,
          namespaces: loadedNamespaces,
          everyItemHasNamespace,
        }
      : undefined;

    return merged;
  }

  /** Whether the store holds the namespace of the item from a newer list than the one of this load. */
  private isListedSince(load: StoreLoad | undefined, item: K): boolean {
    const namespace = item.getNs() ?? "";
    const since = load?.listedSince.get(namespace);

    if (!load || since === undefined) {
      return false;
    }

    const version = listedVersion(load, namespace);

    return version !== undefined && version < since;
  }

  /**
   * Lets go of what the store keeps of its items to work out the next change from the last one. A
   * load, unlike a flush of the watch, makes every object anew, so none of it would save work, and
   * it would hold the whole previous list in memory until each of the views that read it asks again.
   */
  private dropItemCaches() {
    this.flushIndex = undefined;
    this.publishedLoad = undefined;
    this.lastContextItems = undefined;
    this.lookupIndexes.clear();
    this.itemCacheClearers.forEach((clear) => clear());
  }

  private readonly itemCacheClearers: (() => void)[] = [];

  /**
   * Has `clear` called when the store lets go of its own caches, for an index another store keeps of
   * these items and brings up to date by the difference. Not part of the extension API.
   */
  onItemCachesDropped(clear: () => void) {
    this.itemCacheClearers.push(clear);
  }

  private hasStockMerge(): boolean {
    const prototype = Object.getPrototypeOf(this);

    return (
      prototype.mergeItems === KubeObjectStore.prototype.mergeItems &&
      prototype.filterItemsOnLoad === KubeObjectStore.prototype.filterItemsOnLoad &&
      prototype.sortItems === (ItemStore.prototype as unknown as { sortItems: unknown }).sortItems
    );
  }

  /**
   * The merge of a load that goes on where the last one of it stopped: `items`
   * are the items of that merge followed by new ones, and nothing wrote to
   * `items` since. The new items are sorted among themselves and merged into
   * the stored list, which gives the list a merge of everything would give
   * (equal items stay in the order the load delivered them), without
   * filtering and sorting what the store already holds. An item the load had
   * not listed before makes way for the listed one, and once the load is
   * complete, those it has not listed at all go.
   */
  private mergeLoadedItemsIncrementally(
    items: K[],
    merge: boolean,
    namespaces: string[],
    load: StoreLoad | undefined,
    isComplete: boolean,
  ): K[] | undefined {
    const last = this.publishedLoad;

    if (
      !last ||
      last.load !== load ||
      last.writes !== this.trackItems() ||
      last.merge !== merge ||
      last.requested !== namespaces ||
      last.listedSince !== (load?.listedSince.size ?? 0) ||
      items.length < last.items.length ||
      !this.hasStockMerge()
    ) {
      return undefined;
    }

    for (let index = 0; index < last.items.length; index += 1) {
      if (items[index] !== last.items[index]) {
        return undefined;
      }
    }

    let added = items.slice(last.items.length);

    if (merge && this.api.isNamespaced) {
      // Items of a namespace the load had not covered, or without one, would
      // change which of the stored items are replaced.
      if (!last.everyItemHasNamespace || added.some((item) => !last.namespaces.has(item.getNs() as string))) {
        return undefined;
      }
    }

    if (last.listedSince) {
      added = added.filter((item) => !this.isListedSince(load, item));
    }

    const { unlisted } = last;
    const gone = new Set<K>();
    const drop = (item: K | undefined) => {
      if (item) {
        gone.add(item);
        unlisted.delete(item.getId());
      }
    };

    if (isComplete) {
      [...unlisted.values()].filter((item) => !this.isListedSince(load, item)).forEach(drop);
    } else if (unlisted.size) {
      added.forEach((item) => drop(unlisted.get(item.getId())));
    }

    const kept = gone.size ? last.published.filter((item) => !gone.has(item)) : last.published;
    const merged = added.length ? new ItemOrder<K>(this.sorting.by, this.sorting.order).merge(kept, added) : kept;

    if (added.length || gone.size) {
      this.items.replace(merged);
    }

    this.publishedLoad = { ...last, writes: this.itemsWrites, published: merged, items };

    return merged;
  }

  @action
  protected mergeItems(
    partialItems: K[],
    { merge = true, updateStore = true, sort = true, filter = true, namespaces }: MergeItemsOptions,
  ): K[] {
    let items = partialItems;

    // update existing items
    if (merge && this.api.isNamespaced) {
      const ns = new Set(namespaces);

      items = [...this.items.filter((item) => !ns.has(item.getNs() as string)), ...partialItems];
    }

    if (filter) items = this.filterItemsOnLoad(items);
    if (sort) items = this.sortItems(items);
    if (updateStore) this.items.replace(items);

    return items;
  }

  @action
  override reset() {
    this.replaceLoads();
    this.emptiedCount++;
    this.heldVersions.clear();
    this.individuallyLoaded.clear();
    this.loadedPart = undefined;
    this.dropItemCaches();
    super.reset();
  }

  private noteIndividuallyLoaded(id: string) {
    // Latest last, and a later list does not make it a listed object
    this.individuallyLoaded.delete(id);
    this.individuallyLoaded.add(id);

    for (const oldest of this.individuallyLoaded) {
      if (this.individuallyLoaded.size <= releaseKeepsLoadedCount) {
        break;
      }

      this.individuallyLoaded.delete(oldest);
    }
  }

  /**
   * Frees the items of a large store that no view subscribes to any longer,
   * so that data nobody looks at stops holding memory. The store is as if
   * never loaded, and loads afresh when a view subscribes again. The
   * objects loaded one by one (the latest few) and the selection of items
   * are kept.
   */
  @action
  release() {
    if (this.items.length < releaseFromItemCount) {
      return;
    }

    this.replaceLoads();
    this.emptiedCount++;
    this.heldVersions.clear();
    this.eventsBuffer.clear();
    this.dropItemCaches();
    this.items.replace(this.items.filter((item) => this.individuallyLoaded.has(item.getId())));
    this.isLoaded = false;
    this.loadedPart = undefined;
    this.isLoading = false;
    this.loadingProgress = undefined;
  }

  protected resetOnError(error: any) {
    if (error) this.reset();
  }

  protected async loadItem(params: { name: string; namespace?: string }): Promise<K | null> {
    return this.api.get(params);
  }

  @action
  async load(params: { name: string; namespace?: string }): Promise<K> {
    const { name, namespace } = params;
    let item: K | null | undefined = this.getByName(name, namespace);

    if (!item) {
      item = await this.loadItem(params);
      assert(item, "Failed to load item from kube");
      // Not appended: a watch flush or a concurrent load may have stored this object while it was fetched.
      this.putItem(item);
    }

    this.noteIndividuallyLoaded(item.getId());

    return item;
  }

  @action
  async loadFromPath(resourcePath: string) {
    const parsedApi = parseKubeApi(resourcePath);

    assert(parsedApi, "resourcePath must be a valid kube api");

    const { namespace, name } = parsedApi;

    assert(name, "name must be part of resourcePath");

    return this.load({ name, namespace });
  }

  protected async createItem(
    params: { name: string; namespace?: string },
    data?: PartialDeep<K, { recurseIntoArrays: true }>,
  ): Promise<K | null> {
    return this.api.create(params, data);
  }

  async create(
    params: { name: string; namespace?: string },
    data?: PartialDeep<K, { recurseIntoArrays: true }>,
  ): Promise<K> {
    const newItem = await this.createItem(params, data);

    assert(newItem, "Failed to create item from kube");
    // The watch may have delivered the new object already.
    this.putItem(newItem);

    return newItem;
  }

  private postUpdate(newItem: K): K {
    this.putItem(newItem);

    return newItem;
  }

  async patch(item: K, patch: PartialDeep<K>, strategy: "strategic" | "merge"): Promise<K>;
  async patch(item: K, patch: JsonPatch, strategy?: "json"): Promise<K>;
  async patch(item: K, patch: PartialDeep<K> | JsonPatch, strategy: KubeApiPatchType = "json"): Promise<K> {
    let rawItem: K | null;

    if (strategy === "json") {
      if (!Array.isArray(patch)) {
        throw new Error("For 'json' patch strategy, patch must be a JsonPatch array");
      }
      rawItem = await this.api.patch(
        {
          name: item.getName(),
          namespace: item.getNs(),
        },
        patch as JsonPatch,
        strategy,
      );
    } else {
      if (Array.isArray(patch)) {
        throw new Error("For 'strategic' or 'merge' patch strategy, patch must be a PartialDeep<Object>");
      }
      rawItem = await this.api.patch(
        {
          name: item.getName(),
          namespace: item.getNs(),
        },
        patch as PartialDeep<K>,
        strategy,
      );
    }

    assert(rawItem, `Failed to patch ${item.getScopedName()} of ${item.kind} ${item.apiVersion}`);

    return this.postUpdate(rawItem);
  }

  async update(item: K, data: PartialDeep<K>): Promise<K> {
    const rawItem = await this.api.update(
      {
        name: item.getName(),
        namespace: item.getNs(),
      },
      data,
    );

    assert(rawItem, `Failed to update ${item.getScopedName()} of ${item.kind} ${item.apiVersion}`);

    return this.postUpdate(rawItem);
  }

  // Every change of the selection renders the whole list, so objects that are
  // removed together are unselected in groups: at most every 250 ms, and with
  // the last of them.
  private readonly removedIds = new Set<string>();
  private removalsInProgress = 0;
  private readonly unselectRemoved = throttle(
    action(() => {
      this.removedIds.forEach((id) => this.selectedItemsIds.delete(id));
      this.removedIds.clear();
    }),
    250,
    { edges: ["trailing"] },
  );

  async remove(item: K) {
    await this.unselectOnceRemoved(item, this.api.delete({ name: item.getName(), namespace: item.getNs() }));
  }

  async removeWithOptions(item: K, deleteOptions?: DeleteOptions) {
    await this.unselectOnceRemoved(
      item,
      this.api.delete({ name: item.getName(), namespace: item.getNs(), deleteOptions }),
    );
  }

  private async unselectOnceRemoved(item: K, removal: Promise<unknown>) {
    this.removalsInProgress++;

    try {
      await removal;
      this.removedIds.add(item.getId());
    } finally {
      this.removalsInProgress--;
      this.unselectRemoved();

      if (this.removalsInProgress === 0) {
        this.unselectRemoved.flush();
      }
    }
  }

  async removeSelectedItems() {
    await Promise.all(this.selectedItems.map((item) => this.remove(item)));
  }

  async removeItems(items: K[]) {
    await Promise.all(items.map((item) => this.remove(item)));
  }

  // collect items from watch-api events to avoid UI blowing up with huge streams of data
  protected readonly eventsBuffer = observable.array<IKubeWatchEvent<D>>([], { deep: false });

  protected bindWatchEventsUpdater(delay = 1000) {
    reaction(
      () => [...this.eventsBuffer],
      () => this.updateFromEventsBuffer(),
      {
        delay,
      },
    );
  }

  /**
   * Ends every watch of the store and refuses new ones, for a store whose API
   * is gone: a watch of a resource the cluster no longer serves only fails.
   */
  stopWatching(): void {
    this.watchingController.abort();
  }

  subscribe({
    onLoadFailure,
    abortController = new AbortController(),
    namespaces,
    background,
  }: KubeObjectStoreSubscribeParams = {}): Disposer {
    if (abortController.signal.aborted || this.watchingController.signal.aborted) {
      // The subscriber went away before it subscribed, e.g. a view that
      // unmounted while its list was loading, or the store stopped watching.
      // A watch started now would outlive it.
      return noop;
    }

    // The listener goes when the subscriber's watch ends, so that a store that
    // keeps watching does not collect one for every subscription it had.
    this.watchingController.signal.addEventListener("abort", () => abortController.abort(), {
      once: true,
      signal: abortController.signal,
    });

    if (this.api.isNamespaced) {
      void (async () => {
        try {
          const loadedNamespaces =
            namespaces ??
            (await Promise.race([
              rejectPromiseBy(abortController.signal),
              waitUntilDefined(() => this.loadedNamespaces.get()),
            ]));

          if (this.dependencies.context.isGlobalWatchEnabled(this.resource) && loadedNamespaces.length === 0) {
            this.watchNamespace("", abortController, { onLoadFailure });
          } else {
            for (const namespace of loadedNamespaces) {
              this.watchNamespace(namespace, abortController, { onLoadFailure, background });
            }
          }
        } catch (error) {
          console.error(`[KUBE-OBJECT-STORE]: failed to subscribe to ${this.api.apiBase}`, error);
        }
      })();
    } else {
      this.watchNamespace("", abortController, { onLoadFailure });
    }

    return () => abortController.abort();
  }

  /**
   * Watches one object by name, for a view that has only that object. The
   * field selector keeps the watch from listing and sending every object of
   * the resource.
   */
  subscribeObject({
    name,
    namespace,
    resourceVersion,
    onLoadFailure,
    abortController = new AbortController(),
  }: KubeObjectStoreSubscribeObjectParams): Disposer {
    if (abortController.signal.aborted || this.watchingController.signal.aborted) {
      return noop;
    }

    this.watchingController.signal.addEventListener("abort", () => abortController.abort(), {
      once: true,
      signal: abortController.signal,
    });

    const objectNamespace = this.api.isNamespaced ? (namespace ?? "default") : "";
    const fieldSelector = `metadata.name=${name}`;
    // The resourceVersions of the namespace are the positions of its list
    // watch. The events of the object must not move them, and the position of
    // the object watch must not move with them.
    const resourceVersionKey = `object/${objectNamespace}/${name}`;

    if (resourceVersion) {
      this.api.setResourceVersion(resourceVersionKey, resourceVersion);
    }

    // The error of a failed read, kept until one succeeds.
    let readError: Error | undefined;

    this.watchResource({
      namespace: objectNamespace,
      query: { fieldSelector },
      resourceVersionKey,
      abortController,
      onLoadFailure,
      requiresStoreLoaded: false,
      reload: async (signal) => {
        try {
          // The read records its resourceVersion under the key of the object
          // watch, which resumes from it, so that no change of the object since
          // is lost, while the positions of the list watches stay where they are.
          const items =
            (await this.api.list(
              { namespace: objectNamespace, resourceVersionKey, reqInit: { signal } },
              { fieldSelector },
            )) ?? [];

          if (signal.aborted) return undefined;

          this.replaceWatchedObject(
            items.find((item) => item.getName() === name && (item.getNs() ?? "") === objectNamespace),
            name,
            objectNamespace,
          );
        } catch (error) {
          if (signal.aborted) return undefined;

          readError ??= new Error(`Failed to load ${this.api.apiBase}`, { cause: error });
          // Again after each failure, for a load of the store that cleared it meanwhile.
          this.addLoadError(readError, new Set([objectNamespace]));

          return [readError];
        }

        if (readError) {
          this.removeLoadError(readError);
          readError = undefined;
        }

        return undefined;
      },
    });

    return () => abortController.abort();
  }

  @action
  private replaceWatchedObject(item: K | undefined, name: string, namespace: string) {
    const held = this.getByName(name, namespace || undefined);

    // An object read long after its last change is read again at once, as its resourceVersion is too old to watch
    // from. It has not changed then, and the list, which may be long, is left as it is.
    if (held && item && held.getId() === item.getId() && held.getResourceVersion() === item.getResourceVersion()) {
      return;
    }

    if (held && held.getId() !== item?.getId()) {
      this.items.remove(held);
    }

    if (item) {
      this.putItem(item);
    }
  }

  // The subscriptions with a watch that has ended for good, or was never opened
  private readonly deadSubscriptions = new WeakSet<AbortController>();

  /**
   * Whether the subscription made with this controller misses changes for good: a namespace of it
   * had no version to watch from, or the API server ended its watch in a way that is not retried,
   * such as a 401. A watch that failed and is retried catches up from where it was. Only a new load
   * is sure to bring the current items then. Not part of the extension API.
   */
  isSubscriptionDead(abortController: AbortController): boolean {
    return this.deadSubscriptions.has(abortController);
  }

  private watchNamespace(namespace: string, abortController: AbortController, opts: KubeObjectStoreSubscribeParams) {
    if (abortController.signal.aborted) {
      return;
    }

    if (!this.watchedVersion(namespace)) {
      // A namespace that refuses the list was left out of the load: there is nothing to miss in it.
      if (!namespace || (this.dependencies.context.mayList?.(this.resource, namespace) ?? true)) {
        this.deadSubscriptions.add(abortController);
      }

      return;
    }

    // A cluster-wide watch is one per store, but a watch of each namespace is one per namespace:
    // those are counted for the whole cluster, and a namespace past the budget, or of a
    // subscription in the background, is listed again now and then instead.
    const budget = namespace ? this.dependencies.context.namespaceWatchBudget : undefined;
    let releaseWatch = noop;

    if (budget) {
      const release = opts.background ? undefined : budget.acquire();

      if (!release) {
        this.pollNamespace(namespace, abortController.signal, budget, opts.background === true);

        return;
      }

      releaseWatch = release;
      abortController.signal.addEventListener("abort", release, { once: true });
    }

    this.watchResource({
      namespace,
      query: this.watchQuery,
      abortController,
      onLoadFailure: opts.onLoadFailure,
      requiresStoreLoaded: true,
      // From what this store holds, at every restart too.
      position: {
        get: () => this.watchedVersion(namespace),
        advance: (version) => this.advanceHeldVersion(namespace, version),
      },
      onStopped: () => {
        this.deadSubscriptions.add(abortController);
        releaseWatch();
      },
      reload: async (signal, onLoadFailure) => {
        // One watch of the whole cluster follows every namespace, whatever is selected.
        const namespaces = namespace ? [namespace] : this.dependencies.context.allNamespaces;
        let hasFailed = false;
        const items = await this.loadAll({
          namespaces,
          merge: Boolean(namespace),
          onLoadFailure: (error) => {
            hasFailed = true;
            onLoadFailure?.(error);
          },
          reqInit: { signal },
          keepOnFailure: true,
          background: () => opts.background === true,
        });

        return hasFailed || (items === undefined && this.failedLoading)
          ? this.loadErrorsOf(new Set(namespaces))
          : undefined;
      },
    });
  }

  private watchResource({
    namespace,
    query,
    resourceVersionKey,
    abortController,
    onLoadFailure,
    requiresStoreLoaded,
    position,
    onStopped = noop,
    reload,
  }: {
    namespace: string;
    query?: KubeApiQueryParams;
    resourceVersionKey?: string;
    abortController: AbortController;
    onLoadFailure?: OnLoadFailure;
    requiresStoreLoaded: boolean;

    /**
     * Where the watch is, for a watch that resumes from what the store holds. Without it, the watch resumes from the
     * version the API keeps under `resourceVersionKey`, and what it delivers does not move the versions the store holds.
     */
    position?: { get: () => string | undefined; advance: (version: unknown) => void };

    /** Called when the watch ends for good without its subscription ending. */
    onStopped?: () => void;

    /**
     * Reads again what the watch follows, and resolves with nothing once it succeeded, or with the errors a failed read
     * left on the store. `onLoadFailure` reports the errors that come one by one.
     */
    reload: (signal: AbortSignal, onLoadFailure: OnLoadFailure | undefined) => Promise<readonly Error[] | undefined>;
  }) {
    let timedRetry: NodeJS.Timeout;
    let cancelReconnect: Disposer | undefined;
    // Failures in a row since the watch last connected.
    let failures = 0;
    // The resourceVersion of the last watch that failed with a 500 Status.
    let statusFailedFrom: string | undefined;
    // Whether the reads since the last one that succeeded have failed, and the
    // errors the last of them left on the store.
    let reloadFailing = false;
    let reloadErrors: readonly Error[] = [];
    const signal = abortController.signal;
    const { watchReconnect } = this.dependencies;

    // The errors belong to the watch: when its subscription ends, no read will succeed to remove them.
    signal.addEventListener(
      "abort",
      () => {
        for (const error of reloadErrors) {
          this.removeLoadError(error);
        }

        reloadErrors = [];
      },
      { once: true },
    );

    const retryLater = (restart: () => void = startNewWatch) => {
      clearTimeout(timedRetry);
      cancelReconnect?.();
      failures += 1;

      if (watchReconnect) {
        cancelReconnect = watchReconnect.schedule(restart, failures);
      } else {
        timedRetry = setTimeout(restart, 5000);
      }
    };

    // A new read gives a resourceVersion the API server still has. Only a read
    // that succeeded replaces the items and starts the watch: the storage may
    // still be failing, and after a failed read the store still holds what it
    // had, and reads again as a failed watch is retried. A failed read is
    // reported once until one succeeds, so that the subscriber does not collect
    // one per retry.
    const reloadAndWatch = async () => {
      if (signal.aborted) return;

      let reported = false;
      const errors = await reload(
        signal,
        onLoadFailure &&
          ((error) => {
            if (!reloadFailing) {
              reported = true;
              onLoadFailure(error);
            }
          }),
      );

      if (signal.aborted) return;

      if (errors) {
        // A read that failed as a whole reaches its result, not the callback.
        if (!reloadFailing && !reported && errors.length > 0) {
          onLoadFailure?.(errors[errors.length - 1]);
        }

        reloadFailing = true;
        reloadErrors = errors;
        retryLater(reloadAndWatch);
      } else {
        reloadFailing = false;
        reloadErrors = [];
        startNewWatch();
      }
    };

    const onConnect = () => {
      failures = 0;
      statusFailedFrom = undefined;
      watchReconnect?.connected();
    };

    const startNewWatch = () => {
      // A retry or a reload scheduled before the abort must not start a
      // watch the subscriber can no longer stop.
      if (signal.aborted) return;

      this.api.watch({
        namespace,
        query,
        resourceVersionKey,
        abortController,
        callback,
        getResourceVersion: position?.get,
        onBookmark: (version) => {
          if (!signal.aborted) {
            position?.advance(version);
          }
        },
        onConnect,
      });
    };

    const callback: KubeApiWatchCallback<D> = (data, error) => {
      // The fetch of an aborted watch rejects with a DOMException, which is
      // not the `{ type: "aborted" }` shape node-fetch used; without checking
      // the signal the abort would be retried.
      if (signal.aborted || (error as Record<string, unknown> | null)?.type === "aborted") return;

      if (requiresStoreLoaded && !this.isLoaded) {
        // A store that lost what it held, or never loaded, has nothing to resume a watch from
        if (error && !this.isLoading) {
          retryLater(reloadAndWatch);
        }

        return;
      }

      if (error instanceof Response) {
        if (error.status === 404 || error.status === 401) {
          // api has gone, or credentials are not permitted, let's not retry
          onStopped();

          return;
        }

        if (error.status === 410) {
          // resourceVersion has gone, a retry with it can never succeed
          retryLater(reloadAndWatch);
        } else if (error.status === 500) {
          // Storage that cannot tell a compacted revision apart, such as kine
          // (k3s) or k8s-dqlite (MicroK8s), makes the API server answer a watch
          // from a revision it no longer has with a 500 instead of a 410, and
          // the same resourceVersion then fails on every retry. Such a 500 has
          // a Status body. A 500 freelens-proxy sends itself while the cluster
          // is unreachable is plain text: keep the retry for it, as a read
          // failing then would empty the store. A 500 Status can be transient
          // too, a timeout of the storage for example, when a read would fail
          // as well: read again only when it repeats for the same
          // resourceVersion.
          void error
            .json()
            .catch(() => undefined)
            .then((body) => {
              if (signal.aborted) return;

              const resourceVersion = position
                ? position.get()
                : this.api.getResourceVersion(resourceVersionKey ?? namespace);
              const repeated = isKubeStatusData(body) && resourceVersion === statusFailedFrom;

              if (isKubeStatusData(body)) statusFailedFrom = resourceVersion;
              retryLater(repeated ? reloadAndWatch : startNewWatch);
            });
        } else {
          // not sure what to do, best to retry
          retryLater();
        }
      } else if (error instanceof KubeStatus && error.code === 410) {
        clearTimeout(timedRetry);
        // resourceVersion has gone, let's try to reload
        timedRetry = setTimeout(() => void reloadAndWatch(), 1000);
      } else if (error) {
        // not sure what to do, best to retry
        retryLater();
      }

      if (data) {
        // Also for an API whose `watch` does not call `onConnect`.
        failures = 0;
        statusFailedFrom = undefined;
        this.eventsBuffer.push(data);

        if (data.type !== "ERROR") {
          position?.advance(data.object.metadata?.resourceVersion);
        }
      }
    };

    signal.addEventListener("abort", () => {
      clearTimeout(timedRetry);
      cancelReconnect?.();
    });
    startNewWatch();
  }

  /**
   * Keeps a namespace current without a watch: it is listed again every `pollIntervalMs` until
   * the subscription ends. Objects whose version did not change keep their instance, so that a
   * list that brings nothing new changes nothing.
   */
  private pollNamespace(namespace: string, signal: AbortSignal, budget: NamespaceWatchBudget, background: boolean) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopCounting = budget.addPolled(background);

    const poll = async () => {
      const emptiedCount = this.emptiedCount;

      // A load in flight lists the namespace anyway.
      if (this.isLoaded && !this.isLoading) {
        try {
          const items = await budget.poll(
            () =>
              signal.aborted
                ? Promise.resolve(undefined)
                : this.api.list(
                    { namespace, reqInit: { signal }, pageSize: this.pageSize, maxPageSize: this.maxPageSize },
                    this.query,
                  ),
            background,
          );

          if (items && !signal.aborted && this.isLoaded && !this.isLoading && emptiedCount === this.emptiedCount) {
            this.mergePolledNamespace(namespace, items);
            // A watch that takes over the namespace starts from this list
            this.advanceHeldVersion(namespace, this.api.getResourceVersion(namespace));
          }
        } catch (error) {
          if (!isAbortError(error) && !signal.aborted) {
            this.dependencies.logger.warn(`[KUBE-STORE]: failed to list ${this.api.apiBase} in ${namespace}`, error);
          }
        }
      }

      if (!signal.aborted) {
        timer = setTimeout(poll, budget.pollIntervalMs(background));
      }
    };

    // The first lists of many namespaces would otherwise come together, as they were all counted
    // while there were few of them
    timer = setTimeout(poll, Math.random() * budget.pollIntervalMs(background));
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        stopCounting();
      },
      { once: true },
    );
  }

  @action
  private mergePolledNamespace(namespace: string, listed: K[]) {
    const held = new Map<string, K>();

    for (const item of this.items) {
      if (item.getNs() === namespace) {
        held.set(item.getId(), item);
      }
    }

    let changed = listed.length !== held.size;
    const items = listed.map((item) => {
      const current = held.get(item.getId());

      if (current && current.metadata.resourceVersion === item.metadata.resourceVersion) {
        return current;
      }

      changed = true;

      return item;
    });

    if (changed) {
      this.mergeItems(items, { namespaces: [namespace] });
    }
  }

  @action
  protected updateFromEventsBuffer() {
    const events = this.eventsBuffer.clear();

    if (!events.length) return;

    // A store that bounds or filters its items after a flush sees the whole
    // list, so it takes the path that builds it.
    if (
      this.bufferSize !== Infinity ||
      Object.getPrototypeOf(this).limitWatchedItems !== KubeObjectStore.prototype.limitWatchedItems
    ) {
      this.updateFromEventsByRebuilding(events);

      return;
    }

    this.updateFromEventsByKey(events);
  }

  /**
   * Counts the writes to `items`, whoever makes them, so that what the store
   * keeps about its items (the id index, the last published list) can tell
   * whether it still describes them. Returns the count.
   */
  private trackItems(): number {
    if (this.trackedItems !== this.items) {
      this.trackedItems = this.items;
      this.itemsWrites += 1;
      observe(this.items, () => {
        this.itemsWrites += 1;
      });
    }

    return this.itemsWrites;
  }

  /**
   * Applies the events of a flush to the items by id, where the list is
   * rebuilt only to the extent the events change it: a flush of modified
   * objects replaces them in place, deletions leave out their items, and
   * added or re-keyed items are merged into the sorted list instead of
   * sorting all of it. The result is the list `updateFromEventsByRebuilding`
   * gives for the same events and the same items.
   */
  private updateFromEventsByKey(events: IKubeWatchEvent<D>[]) {
    const stockSort =
      Object.getPrototypeOf(this).sortItems === (ItemStore.prototype as unknown as { sortItems: unknown }).sortItems;
    const writes = this.trackItems();
    let index = this.flushIndex;

    if (!index || index.writes !== writes) {
      const byUid = new Map<string, K>();
      let duplicates = false;

      for (const item of this.items.slice()) {
        const size = byUid.size;

        byUid.set(item.getId(), item);
        duplicates ||= byUid.size === size;
      }

      index = { writes, byUid, sorted: undefined, duplicates };
      this.flushIndex = index;
    }

    if (index.duplicates) {
      // Which of two items with one id an event meets is what the rebuilding
      // path decides.
      this.updateFromEventsByRebuilding(events);

      return;
    }

    const { byUid } = index;
    // What the events did. Items the list held: the item an event found, and
    // what became of it (a newer item, or undefined once deleted). Items they
    // added: in the order of the events, with undefined where one was deleted.
    const found = new Map<string, { original: K; current: K | undefined }>();
    const added: (K | undefined)[] = [];
    const addedAt = new Map<string, number>();
    let changed = false;
    let needsSort = false;

    for (const event of events) {
      if (event.type === "ERROR") continue;

      try {
        const { type, object } = event;
        const uid = object.metadata?.uid;

        if (!uid) {
          this.dependencies.logger.warn("[KUBE-STORE]: watch event did not have defined .metadata.uid, skipping", {
            event,
          });
          continue;
        }

        const addedIndex = addedAt.get(uid);
        let entry = addedIndex === undefined ? found.get(uid) : undefined;
        let item: K | undefined;

        if (addedIndex !== undefined) {
          item = added[addedIndex];
        } else if (entry) {
          item = entry.current;
        } else {
          item = byUid.get(uid);

          if (item) {
            entry = { original: item, current: item };
          }
        }

        switch (type) {
          case "ADDED":
          case "MODIFIED": {
            // Kubernetes versions are opaque: equality alone identifies a
            // replay. Do not construct and bind another copy of the same object.
            if (
              item &&
              object.metadata.resourceVersion &&
              item.metadata.resourceVersion === object.metadata.resourceVersion
            ) {
              break;
            }

            const newItem = new this.api.objectConstructor(object);

            if (item === undefined) {
              addedAt.set(uid, added.length);
              added.push(newItem);
              needsSort = true;
            } else {
              needsSort ||= this.sortKeyChanged(item, newItem);

              if (addedIndex !== undefined) {
                added[addedIndex] = newItem;
              } else {
                entry!.current = newItem;
                found.set(uid, entry!);
              }
            }

            changed = true;
            break;
          }
          case "DELETED":
            if (item !== undefined) {
              if (addedIndex !== undefined) {
                added[addedIndex] = undefined;
                addedAt.delete(uid);
              } else {
                entry!.current = undefined;
                found.set(uid, entry!);
              }

              changed = true;
            }
            break;
        }
      } catch (error) {
        this.dependencies.logger.error("[KUBE-STORE]: failed to handle event from watch buffer", { error, event });
      }
    }

    if (!changed) return;

    const live = added.filter((item): item is K => item !== undefined);
    // The items to find in the list: what each of them became, null for deleted.
    const touched = new Map<K, K | null>();
    let deletions = 0;

    for (const { original, current } of found.values()) {
      if (current !== original) {
        touched.set(original, current ?? null);
        deletions += current ? 0 : 1;
      }
    }

    // The index is back once the list is written: a failure in between leaves
    // none, not one that no longer describes the list.
    this.flushIndex = undefined;

    for (const [uid, { current }] of found) {
      if (current) {
        byUid.set(uid, current);
      } else {
        byUid.delete(uid);
      }
    }

    for (const item of live) {
      byUid.set(item.getId(), item);
    }

    const base: K[] = this.items.slice();
    const positions: number[] = [];

    for (let position = 0; position < base.length && positions.length < touched.size; position += 1) {
      if (touched.has(base[position])) {
        positions.push(position);
      }
    }

    if (deletions === 0 && live.length === 0 && !needsSort) {
      // Objects replaced by newer versions that sort where they did.
      for (const position of positions) {
        this.items[position] = touched.get(base[position])!;
      }

      index.writes = this.itemsWrites;
      this.flushIndex = index;

      return;
    }

    // `base` as the rebuilding path sees it before it sorts: replaced items
    // in place, deleted ones gone, added ones last. `ranks` tell where each of
    // the items that stay was in `base`.
    const order = new ItemOrder<K>(this.sorting.by, this.sorting.order);
    const merging = needsSort && stockSort && (index.sorted ??= order.isSorted(base));
    const ranks = new Int32Array(base.length);
    const kept: K[] = [];
    const moved: { item: K; rank: number }[] = [];
    const keep = (from: number, to: number) => {
      for (let position = from; position < to; position += 1) {
        ranks[kept.length] = position;
        kept.push(base[position]);
      }
    };
    let from = 0;

    for (const position of positions) {
      keep(from, position);
      from = position + 1;

      const item = touched.get(base[position]);

      if (item === null || item === undefined) continue;

      if (merging && this.sortKeyChanged(base[position], item)) {
        moved.push({ item, rank: position });
      } else {
        ranks[kept.length] = position;
        kept.push(item);
      }
    }

    keep(from, base.length);

    let next: K[];

    if (!needsSort) {
      next = kept;
    } else if (merging) {
      live.forEach((item, at) => moved.push({ item, rank: base.length + at }));
      next = moved.length ? order.mergeRanked(kept, ranks, moved) : kept;
    } else {
      next = this.sortItems([...kept, ...live]);
    }

    if (next.length !== base.length || next.some((item, position) => item !== base[position])) {
      this.items.replace(next);
    }

    if (needsSort) {
      index.sorted = merging || (stockSort ? true : undefined);
    }

    index.writes = this.itemsWrites;
    this.flushIndex = index;
  }

  /**
   * The flush as it was before it worked by id: the list is copied, the events
   * applied to the copy, and the whole of it replaced, sorted when an event
   * added an item or changed a sort key. Stores that bound their list need it.
   */
  private updateFromEventsByRebuilding(events: IKubeWatchEvent<D>[]) {
    // Build once per flush, so direct array writes, reloads and resets cannot
    // leave a stale index. Tombstones keep later indices valid after a delete.
    const items: (K | undefined)[] = this.getItems();
    const indexByUid = new Map(items.map((item, index) => [item!.getId(), index]));
    let changed = false;
    let needsSort = false;

    for (const event of events) {
      if (event.type === "ERROR") continue;

      try {
        const { type, object } = event;
        const uid = object.metadata?.uid;

        if (!uid) {
          this.dependencies.logger.warn("[KUBE-STORE]: watch event did not have defined .metadata.uid, skipping", {
            event,
          });
          continue;
        }

        const index = indexByUid.get(uid);
        const item = index === undefined ? undefined : items[index];

        switch (type) {
          case "ADDED":
          case "MODIFIED": {
            // Kubernetes versions are opaque: equality alone identifies a
            // replay. Do not construct and bind another copy of the same object.
            if (
              item &&
              object.metadata.resourceVersion &&
              item.metadata.resourceVersion === object.metadata.resourceVersion
            ) {
              break;
            }

            const newItem = new this.api.objectConstructor(object);

            if (index === undefined) {
              indexByUid.set(uid, items.length);
              items.push(newItem);
              needsSort = true;
            } else {
              needsSort ||= this.sortKeyChanged(item!, newItem);
              items[index] = newItem;
            }

            changed = true;
            break;
          }
          case "DELETED":
            if (index !== undefined) {
              items[index] = undefined;
              indexByUid.delete(uid);
              changed = true;
            }
            break;
        }
      } catch (error) {
        this.dependencies.logger.error("[KUBE-STORE]: failed to handle event from watch buffer", { error, event });
      }
    }

    if (changed) {
      const retained = this.limitWatchedItems(
        items.filter((item): item is K => item !== undefined).slice(-this.bufferSize),
      );

      this.items.replace(needsSort ? this.sortItems(retained) : retained);
    }
  }
}
