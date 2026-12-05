/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject } from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { observe } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createForbiddenNamespaces } from "../forbidden-namespaces";
import { KubeObjectStore } from "../kube-object.store";
import { createNamespaceWatchBudget } from "../namespace-watch-budget";

import type { KubeApi, KubeApiWatchOptions } from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor } from "@freelensapp/kube-object";

import type { ClusterContext } from "../../../renderer/cluster-frame-context/cluster-frame-context";
import type { KubeApiResourceDescriptor } from "../../rbac";
import type { NamespaceWatchBudget } from "../namespace-watch-budget";

type WatchOptions = KubeApiWatchOptions<KubeObject, KubeJsonApiDataFor<KubeObject>>;

const namespaces = ["ns1", "ns2", "ns3"];

const objectNamed = (name: string, namespace: string, resourceVersion = "1") =>
  new KubeObject({
    apiVersion: "v1",
    kind: "Foo",
    metadata: {
      name,
      resourceVersion,
      uid: `uid-${namespace}-${name}`,
      namespace,
      selfLink: `/some/self/link/${namespace}/${name}`,
    },
  });

/** A cluster where the user may list and watch the given resources (`group/resource`) in all namespaces at once */
const contextWhere = (
  globalResources: string[],
  namespaceWatchBudget?: NamespaceWatchBudget,
): ClusterContext & { asked: (KubeApiResourceDescriptor | undefined)[] } => {
  const asked: (KubeApiResourceDescriptor | undefined)[] = [];
  const isGlobal = (resource?: KubeApiResourceDescriptor) => {
    asked.push(resource);

    return resource !== undefined && globalResources.includes(`${resource.group}/${resource.apiName}`);
  };

  return {
    allNamespaces: namespaces,
    contextNamespaces: namespaces,
    hasSelectedAll: true,
    isLoadingAll: (selected) => namespaces.every((namespace) => selected.includes(namespace)),
    isGlobalListEnabled: isGlobal,
    isGlobalWatchEnabled: isGlobal,
    namespaceWatchBudget,
    asked,
  };
};

const createStore = (resource: { apiGroup: string; apiResource: string }, context: ClusterContext) => {
  const held = new Map(namespaces.map((namespace) => [namespace, [objectNamed("a", namespace)]]));
  const list = vi.fn(async ({ namespace }: { namespace?: string }) =>
    namespace ? (held.get(namespace) ?? []) : [...held.values()].flat(),
  );
  const watches: WatchOptions[] = [];
  const watch = vi.fn((options: WatchOptions) => {
    watches.push(options);

    return noop;
  });
  const api = {
    ...resource,
    isNamespaced: true,
    apiBase: `/apis/${resource.apiGroup}/v1/${resource.apiResource}`,
    list,
    watch,
    getResourceVersion: () => "1",
    setResourceVersion: noop,
  } as unknown as KubeApi<KubeObject>;
  const store = new KubeObjectStore<KubeObject>(
    { context, logger: { debug: noop, error: noop, info: noop, silly: noop, warn: noop } },
    api,
  );

  return { store, list, watch, watches, held };
};

describe("KubeObjectStore of a user who may list and watch some resources in all namespaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("lists and watches an allowed resource with one request each", async () => {
    const context = contextWhere(["/pods"]);
    const { store, list, watches } = createStore({ apiGroup: "", apiResource: "pods" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(list.mock.calls.map(([options]) => options.namespace).filter(Boolean)).toEqual([]);
    expect(watches.map(({ namespace }) => namespace)).toEqual([""]);
    expect(context.asked).toContainEqual({ group: "", apiName: "pods" });
  });

  it("lists and watches any other resource namespace by namespace", async () => {
    const context = contextWhere(["/pods"]);
    const { store, list, watches } = createStore({ apiGroup: "", apiResource: "secrets" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(list.mock.calls.map(([options]) => options.namespace).sort()).toEqual(namespaces);
    expect(watches.map(({ namespace }) => namespace).sort()).toEqual(namespaces);
  });

  it("names the resource with its group", async () => {
    const context = contextWhere(["apps/deployments"]);
    const { store, watches } = createStore({ apiGroup: "apps", apiResource: "deployments" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(watches.map(({ namespace }) => namespace)).toEqual([""]);
  });
});

describe("KubeObjectStore watches of single namespaces past the cluster's budget", () => {
  const pollIntervalMs = 30_000;
  let budget: NamespaceWatchBudget;

  beforeEach(() => {
    vi.useFakeTimers();
    budget = createNamespaceWatchBudget({ limit: 2, pollIntervalMs });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const subscribed = async () => {
    const result = createStore({ apiGroup: "", apiResource: "secrets" }, contextWhere([], budget));
    const abortController = new AbortController();

    await result.store.loadAll({ namespaces });
    result.list.mockClear();
    result.store.subscribe({ abortController });
    await vi.advanceTimersByTimeAsync(0);

    return { ...result, abortController };
  };

  it("watches the namespaces the budget has room for, and lists the others again periodically", async () => {
    const { watches, list } = await subscribed();

    expect(watches.map(({ namespace }) => namespace)).toEqual(["ns1", "ns2"]);
    expect(list).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    expect(list.mock.calls.map(([options]) => options.namespace)).toEqual(["ns3"]);

    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    expect(list.mock.calls.map(([options]) => options.namespace)).toEqual(["ns3", "ns3"]);
  });

  it("first polls are spread over the interval", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
    const { list } = await subscribed();

    await vi.advanceTimersByTimeAsync(pollIntervalMs * 0.25 - 1);
    expect(list).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(1);

    random.mockRestore();
  });

  it("shows what changed in a listed namespace, and keeps the objects that did not", async () => {
    const { store, held } = await subscribed();
    const unchanged = store.items.find((item) => item.getNs() === "ns3");

    held.set("ns3", [objectNamed("a", "ns3"), objectNamed("b", "ns3")]);
    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    const listed = store.items.filter((item) => item.getNs() === "ns3");

    expect(listed.map((item) => item.getName())).toEqual(["a", "b"]);
    expect(listed[0]).toBe(unchanged);
    expect(store.items.filter((item) => item.getNs() !== "ns3")).toHaveLength(2);

    held.set("ns3", [objectNamed("b", "ns3", "2")]);
    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    expect(store.items.filter((item) => item.getNs() === "ns3").map((item) => item.getResourceVersion())).toEqual([
      "2",
    ]);
  });

  it("does not replace the items when a list brings nothing new", async () => {
    const { store } = await subscribed();
    let changes = 0;

    observe(store.items, () => changes++);
    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    expect(changes).toBe(0);
  });

  it("gives the watches back and stops listing when the subscription ends", async () => {
    const { list, abortController } = await subscribed();

    expect(budget.acquire()).toBeUndefined();

    abortController.abort();
    await vi.advanceTimersByTimeAsync(pollIntervalMs * 3);

    expect(list).not.toHaveBeenCalled();
    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeUndefined();
  });

  it("counts the namespaces it lists for the budget's rate, until the subscription ends", async () => {
    budget = createNamespaceWatchBudget({ limit: 2, pollIntervalMs, pollsPerSecond: 1 / 60 });

    const { abortController } = await subscribed();

    expect(budget.pollIntervalMs(false)).toBe(60_000);

    abortController.abort();

    expect(budget.pollIntervalMs(false)).toBe(pollIntervalMs);
  });

  it("gives the watches back when the subscription ends at once", async () => {
    const result = createStore({ apiGroup: "", apiResource: "secrets" }, contextWhere([], budget));
    const abortController = new AbortController();

    await result.store.loadAll({ namespaces });
    result.store.subscribe({ abortController, namespaces });
    abortController.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeDefined();
  });

  it("does not count a cluster-wide watch", async () => {
    const { store, watches } = createStore({ apiGroup: "", apiResource: "pods" }, contextWhere(["/pods"], budget));

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(watches.map(({ namespace }) => namespace)).toEqual([""]);
    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeDefined();
  });
});

describe("KubeObjectStore of a user who may not list a resource in some namespaces", () => {
  const forbidden = { code: 403 };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const listedNamespaces = (list: { mock: { calls: { namespace?: string }[][] } }) =>
    list.mock.calls.map(([options]) => options.namespace).sort();

  it("remembers a 403 and does not list the namespace again", async () => {
    const forbiddenNamespaces = createForbiddenNamespaces();
    const context: ClusterContext = {
      ...contextWhere([]),
      mayList: forbiddenNamespaces.mayList,
      noteForbidden: forbiddenNamespaces.note,
    };
    const { store, list } = createStore({ apiGroup: "", apiResource: "secrets" }, context);
    const onLoadFailure = vi.fn();

    list.mockImplementation(async ({ namespace }: { namespace?: string }) => {
      if (namespace === "ns2") {
        throw forbidden;
      }

      return [objectNamed("a", namespace ?? "")];
    });

    await store.loadAll({ namespaces, onLoadFailure });

    expect(listedNamespaces(list)).toEqual(namespaces);
    expect(onLoadFailure).toHaveBeenCalledTimes(1);

    list.mockClear();
    onLoadFailure.mockClear();
    await store.loadAll({ namespaces, onLoadFailure });

    expect(listedNamespaces(list)).toEqual(["ns1", "ns3"]);
    expect(onLoadFailure).not.toHaveBeenCalled();
    expect(store.items.map((item) => item.getNs()).sort()).toEqual(["ns1", "ns3"]);
  });

  it("does not list, watch or report a namespace the context says may not be listed", async () => {
    const context: ClusterContext = { ...contextWhere([]), mayList: (_resource, namespace) => namespace !== "ns2" };
    const { store, list, watches } = createStore({ apiGroup: "", apiResource: "secrets" }, context);
    const onLoadFailure = vi.fn();

    await store.loadAll({ namespaces, onLoadFailure });
    store.subscribe({ onLoadFailure });
    await vi.advanceTimersByTimeAsync(0);

    expect(listedNamespaces(list)).toEqual(["ns1", "ns3"]);
    expect(watches.map(({ namespace }) => namespace).sort()).toEqual(["ns1", "ns3"]);
    expect(onLoadFailure).not.toHaveBeenCalled();
    expect(store.failedLoading).toBe(false);
    expect(store.isLoaded).toBe(true);
  });

  it("loads without a request when no namespace may be listed", async () => {
    const context: ClusterContext = { ...contextWhere([]), mayList: () => false };
    const { store, list } = createStore({ apiGroup: "", apiResource: "secrets" }, context);

    await store.loadAll({ namespaces });

    expect(list).not.toHaveBeenCalled();
    expect(store.isLoaded).toBe(true);
    expect(store.items).toHaveLength(0);
  });
});
