/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject, KubeStatus } from "@freelensapp/kube-object";
import { noop, WrappedAbortController } from "@freelensapp/utilities";
import { observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFullyLoaded, isLoadedFor } from "../../common/k8s-api/is-fully-loaded";
import { KubeObjectStore } from "../../common/k8s-api/kube-object.store";
import { createNamespaceWatchBudget } from "../../common/k8s-api/namespace-watch-budget";
import { KubeWatchApi } from "./kube-watch-api";

import type { KubeApi, KubeApiWatchOptions } from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor } from "@freelensapp/kube-object";
import type { Logger } from "@freelensapp/logger";

type WatchOptions = KubeApiWatchOptions<KubeObject, KubeJsonApiDataFor<KubeObject>>;

interface ListOptions {
  namespace?: string;
  onPage?: (page: unknown) => void;
  reqInit?: RequestInit;
}

const logger: Logger = { debug: noop, error: noop, info: noop, silly: noop, warn: noop };
const allNamespaces = ["alpha", "beta", "zeta"];

const objectIn = (namespace: string, name: string, resourceVersion = "1") =>
  new KubeObject({
    apiVersion: "v1",
    kind: "Foo",
    metadata: {
      name,
      namespace,
      resourceVersion,
      uid: `uid-${namespace}-${name}`,
      selfLink: `/api/v1/namespaces/${namespace}/foos/${name}`,
    },
  });

/**
 * The real store and the real KubeWatchApi against a fake API server that gives the list of the
 * whole cluster in pages of one namespace each, the next one when the test asks for it.
 */
const createEnvironment = ({ selection = allNamespaces, isClusterWide = true, hasWatchBudget = false } = {}) => {
  const selected = observable.box<string[]>(selection, { deep: false });
  const clusterContext = {
    allNamespaces,
    get contextNamespaces() {
      return selected.get();
    },
    get hasSelectedAll() {
      return allNamespaces.every((namespace) => selected.get().includes(namespace));
    },
    isLoadingAll: (given: string[]) => allNamespaces.every((namespace) => given.includes(namespace)),
    isGlobalWatchEnabled: () => isClusterWide,
    isGlobalListEnabled: () => isClusterWide,
    ...(hasWatchBudget && { namespaceWatchBudget: createNamespaceWatchBudget() }),
  };
  const server = new Map(
    allNamespaces.map((namespace) => [namespace, [objectIn(namespace, "item-0"), objectIn(namespace, "item-1")]]),
  );
  let version = 100;
  const remembered = new Map<string, string>();
  const lists: string[] = [];
  const failing = new Set<string>();
  const held = new Map<string, () => void>();
  const watches: { namespace: string; signal: AbortSignal; opts: WatchOptions }[] = [];
  const waiting: (() => void)[] = [];
  let isPaged = false;
  const list = async ({ namespace = "", onPage, reqInit }: ListOptions = {}) => {
    const signal = reqInit?.signal;
    const resourceVersion = String(++version);
    const pages = namespace ? [[...server.get(namespace)!]] : allNamespaces.map((each) => [...server.get(each)!]);
    const total = pages.flat().length;
    const items: KubeObject[] = [];
    const wait = (add: (resume: () => void) => void) =>
      new Promise<void>((resolve, reject) => {
        add(resolve);
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });

    lists.push(namespace);

    if (held.has(namespace)) {
      await wait((resume) => held.set(namespace, resume));
    }

    for (const page of namespace || isPaged ? pages : [pages.flat()]) {
      if (!namespace && isPaged) {
        await wait((resume) => waiting.push(resume));
      }

      signal?.throwIfAborted();

      if (failing.has(namespace)) {
        throw new Error(`timed out: ${namespace || "every namespace"}`);
      }

      items.push(...page);
      remembered.set(namespace, resourceVersion);
      remembered.set("", resourceVersion);
      onPage?.({
        items: page,
        loaded: items.length,
        remainingItemCount: total - items.length,
        resourceVersion,
        done: items.length === total,
      });
    }

    return items;
  };
  const api = {
    isNamespaced: true,
    apiBase: "/api/v1/foos",
    kind: "Foo",
    objectConstructor: KubeObject,
    list,
    watch: (opts: WatchOptions) => {
      const controller = new WrappedAbortController(opts.abortController);

      watches.push({ namespace: opts.namespace ?? "", signal: controller.signal, opts });

      return () => controller.abort();
    },
    getResourceVersion: (namespace = "") => remembered.get(namespace),
    setResourceVersion: (namespace: string, resourceVersion: string) => remembered.set(namespace, resourceVersion),
  };
  const store = new KubeObjectStore<KubeObject>(
    { context: clusterContext, logger },
    api as unknown as KubeApi<KubeObject>,
  );
  const { subscribeStores } = new KubeWatchApi({ clusterContext, logger });
  const settle = () => vi.advanceTimersByTimeAsync(0);

  return {
    store,
    server,
    lists,
    settle,
    subscribe: (options?: Parameters<typeof subscribeStores>[1]) => subscribeStores([store], options),
    select: (namespaces: string[]) => runInAction(() => selected.set(namespaces)),
    /** From now on the list of the whole cluster waits before each of its pages. */
    pageLists: () => {
      isPaged = true;
    },
    nextPage: async () => {
      waiting.shift()?.();
      // The pages are published at most every 250 ms
      await vi.advanceTimersByTimeAsync(300);
    },
    /** Has the list of the namespace wait, "" for the list of the whole cluster. */
    holdList: (namespace: string) => held.set(namespace, noop),
    releaseList: async (namespace: string) => {
      const resume = held.get(namespace);

      held.delete(namespace);
      resume?.();
      await settle();
    },
    failing,
    openWatches: () => watches.filter(({ signal }) => !signal.aborted),
    emit: async (watch: { opts: WatchOptions }, type: "ADDED" | "MODIFIED" | "DELETED", object: KubeObject) => {
      watch.opts.callback?.({ type, object } as never, null);
      await vi.advanceTimersByTimeAsync(1000);
    },
    expire: async (watch: { opts: WatchOptions }) => {
      watch.opts.callback?.(
        null,
        new KubeStatus({ kind: "Status", apiVersion: "v1", code: 410, status: "Failure" } as never),
      );
      await vi.advanceTimersByTimeAsync(1500);
    },
    /** The objects of a namespace the store holds, with their versions. */
    itemsIn: (namespace: string) =>
      store.items
        .filter((item) => item.getNs() === namespace)
        .map((item) => `${item.getName()}@${item.getResourceVersion()}`),
    namespacesHeld: () => [...new Set(store.items.map((item) => item.getNs()))].sort(),
  };
};

describe("loads of a store that overlap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(noop);
    vi.spyOn(console, "log").mockImplementation(noop);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("given a loaded namespace, while the list of every namespace is streaming in", () => {
    it.each([
      ["is left", (leave: () => void) => leave()],
      ["goes on", noop],
    ])("keeps the objects that no page has listed yet, when the view %s", async (_, act) => {
      const { subscribe, settle, pageLists, nextPage, itemsIn, namespacesHeld } = createEnvironment({
        selection: ["zeta"],
      });

      subscribe();
      await settle();
      pageLists();

      const leave = subscribe({ followAllNamespaces: true });

      await settle();
      await nextPage();
      expect(namespacesHeld()).toEqual(["alpha", "zeta"]);

      act(leave);
      await nextPage();
      await nextPage();

      expect(itemsIn("zeta")).toEqual(["item-0@1", "item-1@1"]);
    });

    it("keeps them when a later page fails, for a load that keeps what it has", async () => {
      const { store, subscribe, settle, pageLists, nextPage, failing, itemsIn } = createEnvironment({
        selection: ["zeta"],
      });

      subscribe();
      await settle();
      pageLists();
      void store.loadAll({ namespaces: allNamespaces, keepOnFailure: true });
      await settle();
      await nextPage();
      failing.add("");
      await nextPage();

      expect(store.failedLoading).toBe(true);
      expect(itemsIn("zeta")).toEqual(["item-0@1", "item-1@1"]);
    });

    it("shows the newer objects of the pages, and drops at the end what the list does not have", async () => {
      const { store, server, subscribe, settle, pageLists, nextPage, itemsIn } = createEnvironment();

      subscribe();
      await settle();
      server.set("alpha", [objectIn("alpha", "item-1", "50"), objectIn("alpha", "item-2", "51")]);
      server.set("zeta", [objectIn("zeta", "item-1", "52")]);
      pageLists();
      void store.loadAll();
      await settle();
      await nextPage();

      expect(itemsIn("alpha")).toEqual(["item-0@1", "item-1@50", "item-2@51"]);
      expect(store.items.map((item) => item.getName())).toEqual(store.items.map((item) => item.getName()).sort());

      await nextPage();
      await nextPage();

      expect(itemsIn("alpha")).toEqual(["item-1@50", "item-2@51"]);
      expect(itemsIn("beta")).toEqual(["item-0@1", "item-1@1"]);
      expect(itemsIn("zeta")).toEqual(["item-1@52"]);
    });
  });

  describe("given the list of every namespace is streaming in, when details load one namespace", () => {
    it("goes on filling the list and reporting its progress", async () => {
      const { store, subscribe, settle, pageLists, nextPage, namespacesHeld } = createEnvironment();

      pageLists();
      subscribe({ onLoadFailure: noop });
      await settle();
      await nextPage();
      expect(namespacesHeld()).toEqual(["alpha"]);
      expect(store.loadingProgress).toEqual({ loaded: 2, total: 6 });

      subscribe({ namespaces: ["zeta"] });
      await settle();

      expect(namespacesHeld()).toEqual(["alpha", "zeta"]);
      expect(isFullyLoaded(store)).toBe(false);
      expect(store.isLoading).toBe(true);
      expect(store.loadingProgress).toEqual({ loaded: 2, total: 6 });

      await nextPage();

      expect(namespacesHeld()).toEqual(["alpha", "beta", "zeta"]);
      expect(store.loadingProgress).toEqual({ loaded: 4, total: 6 });

      await nextPage();

      expect(isFullyLoaded(store)).toBe(true);
      expect(store.isLoading).toBe(false);
      expect(store.loadingProgress).toBeUndefined();
      expect(store.items).toHaveLength(6);
    });

    it("goes on for the view that returns after details were opened and closed", async () => {
      const { store, subscribe, settle, pageLists, nextPage } = createEnvironment();

      pageLists();
      subscribe({ onLoadFailure: noop })();
      await settle();
      subscribe({ namespaces: ["zeta"] })();
      await settle();
      subscribe({ onLoadFailure: noop });
      await nextPage();

      expect(store.items).toHaveLength(4);
      expect(store.loadingProgress).toEqual({ loaded: 2, total: 6 });
    });

    it("does not put the older state of the namespace back with a page that began before", async () => {
      const { server, subscribe, settle, pageLists, nextPage, itemsIn, openWatches, emit } = createEnvironment();

      pageLists();
      subscribe({ onLoadFailure: noop });
      await settle();
      // What the server has after the list of the whole cluster took its snapshot
      const before = server.get("alpha")!;

      server.set("alpha", [objectIn("alpha", "item-0", "150"), objectIn("alpha", "new", "151")]);
      subscribe({ namespaces: ["alpha"] });
      await settle();
      server.set("alpha", before);
      await emit(openWatches()[0], "MODIFIED", objectIn("alpha", "item-0", "160"));
      await nextPage();

      expect(itemsIn("alpha")).toEqual(["item-0@160", "new@151"]);

      await nextPage();
      await nextPage();

      expect(itemsIn("alpha")).toEqual(["item-0@160", "new@151"]);
      // The watch of the cluster goes on from its own list, and brings what came after it in the other namespaces
      expect(openWatches().map(({ namespace, opts }) => [namespace, opts.getResourceVersion?.()])).toEqual([
        ["alpha", "160"],
        ["", "101"],
      ]);
    });

    it("stops the pages of a list that a newer list of the same namespaces replaces", async () => {
      const { store, subscribe, settle, pageLists, nextPage } = createEnvironment();

      pageLists();
      subscribe({ onLoadFailure: noop });
      await settle();
      void store.loadAll();
      await settle();
      await nextPage();

      expect(store.items).toHaveLength(0);
      expect(store.loadingProgress).toBeUndefined();
    });
  });

  describe("given the watch of every namespace, with one of them selected", () => {
    it("lists every namespace again when it expires, and goes on from that list", async () => {
      const { subscribe, settle, lists, openWatches, expire, namespacesHeld } = createEnvironment({
        selection: ["zeta"],
      });

      subscribe({ followAllNamespaces: true, onLoadFailure: noop });
      await settle();
      await expire(openWatches()[0]);

      expect(namespacesHeld()).toEqual(allNamespaces);
      expect(lists).toEqual(["", ""]);
      expect(openWatches().at(-1)?.opts.getResourceVersion?.()).toBe("102");
    });
  });

  describe("given the list of the namespace of an object fails", () => {
    it("keeps what the list that was left has of it", async () => {
      // With a budget, the watches of single namespaces of a list that was left are lists now and then,
      // which the details do not rely on
      const { store, subscribe, settle, failing, namespacesHeld, lists } = createEnvironment({
        isClusterWide: false,
        hasWatchBudget: true,
      });

      subscribe({ onLoadFailure: noop })();
      await vi.advanceTimersByTimeAsync(5000);
      expect(namespacesHeld()).toEqual(allNamespaces);

      lists.length = 0;
      failing.add("beta");
      subscribe({ namespaces: ["beta"] });
      await settle();

      expect(lists).toEqual(["beta"]);
      expect(namespacesHeld()).toEqual(allNamespaces);
      // The rest of the store is as good as before, for the checks that read it
      expect(isFullyLoaded(store)).toBe(true);
      expect(store.failedLoading).toBe(false);
    });

    it("lists it again when the details are opened again", async () => {
      const { store, subscribe, settle, failing, itemsIn } = createEnvironment();

      failing.add("beta");
      subscribe({ namespaces: ["beta"] })();
      await settle();
      expect(store.failedLoading).toBe(true);

      failing.clear();
      subscribe({ namespaces: ["beta"] });
      await settle();

      expect(itemsIn("beta")).toHaveLength(2);
      expect(isLoadedFor(store, "beta")).toBe(true);
    });

    it("does not count the namespace as loaded, also with another one loaded", async () => {
      const { store, subscribe, settle, failing } = createEnvironment();

      failing.add("beta");
      subscribe({ namespaces: ["beta"] });
      await settle();
      expect(store.isLoaded).toBe(false);

      subscribe({ namespaces: ["alpha"] });
      await settle();

      expect(isLoadedFor(store, "alpha")).toBe(true);
      expect(isLoadedFor(store, "beta")).toBe(false);
      expect(isLoadedFor(store, undefined)).toBe(false);

      subscribe();
      await settle();

      expect(isLoadedFor(store, "beta")).toBe(true);
      expect(isLoadedFor(store, undefined)).toBe(true);
    });
  });

  describe("given a view that does not ask for failures has started the watch of a store", () => {
    it("fails the store as a whole while only that view and the checks use it", async () => {
      const { store, subscribe, settle, failing } = createEnvironment({ isClusterWide: false });

      failing.add("beta");
      subscribe();
      subscribe({ onLoadFailure: noop, background: true, retryFailedLoad: true });
      await settle();

      expect(store.isLoaded).toBe(false);
      expect(store.failedLoading).toBe(true);
    });

    it("tells the view that takes it over of the next failure, which gets what could be loaded", async () => {
      const { store, subscribe, settle, failing, namespacesHeld } = createEnvironment({ isClusterWide: false });
      const onLoadFailure = vi.fn();

      failing.add("beta");
      subscribe()();
      await settle();
      expect(store.isLoaded).toBe(false);

      subscribe({ onLoadFailure, retryFailedLoad: true });
      await settle();

      expect(onLoadFailure).toHaveBeenCalledTimes(1);
      expect(store.isLoaded).toBe(true);
      expect(namespacesHeld()).toEqual(["alpha", "zeta"]);
    });

    it("tells the view that joins while the list that fails is still under way", async () => {
      const { subscribe, settle, failing, holdList, releaseList, namespacesHeld, lists } = createEnvironment({
        isClusterWide: false,
      });
      const onLoadFailure = vi.fn();

      failing.add("beta");
      holdList("beta");
      subscribe();
      await settle();
      subscribe({ onLoadFailure, retryFailedLoad: true });
      await settle();
      await releaseList("beta");

      expect(onLoadFailure).toHaveBeenCalledTimes(1);
      expect(namespacesHeld()).toEqual(["alpha", "zeta"]);
      expect(lists.filter((namespace) => namespace === "beta")).toHaveLength(2);
    });
  });

  describe("given one of the selected namespaces failed to load", () => {
    const load = async (environment: ReturnType<typeof createEnvironment>) => {
      environment.failing.add("beta");
      environment.subscribe({ onLoadFailure: noop });
      await environment.settle();

      return environment.store.loadErrors.map(({ cause }) => String(cause));
    };

    it("keeps its error when details load another namespace", async () => {
      const environment = createEnvironment({ isClusterWide: false });
      const errors = await load(environment);

      expect(errors).toEqual(["Error: timed out: beta"]);
      environment.subscribe({ namespaces: ["alpha"] });
      await environment.settle();

      expect(environment.store.loadErrors.map(({ cause }) => String(cause))).toEqual(errors);
    });

    it("drops its error when the namespace itself loads, or is no longer selected", async () => {
      const environment = createEnvironment({ isClusterWide: false });

      await load(environment);
      await environment.store.loadAll({ namespaces: ["beta"], keepOnFailure: true });
      expect(environment.store.loadErrors).toHaveLength(1);

      environment.failing.clear();
      await environment.store.loadAll({ namespaces: ["beta"] });
      expect(environment.store.loadErrors).toHaveLength(0);

      await load(environment);
      await environment.store.loadAll({ namespaces: ["beta"], keepOnFailure: true });
      environment.select(["alpha", "zeta"]);
      await environment.settle();
      expect(environment.store.loadErrors).toHaveLength(0);
    });
  });
});
