/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject } from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KubeObjectStore } from "../../common/k8s-api/kube-object.store";
import { createNamespaceWatchBudget } from "../../common/k8s-api/namespace-watch-budget";
import { KubeWatchApi, storeLingerMs } from "./kube-watch-api";

import type { KubeApi, KubeApiWatchOptions } from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor } from "@freelensapp/kube-object";
import type { Logger } from "@freelensapp/logger";

import type { NamespaceWatchBudget } from "../../common/k8s-api/namespace-watch-budget";
import type { ClusterContext } from "../cluster-frame-context/cluster-frame-context";

type WatchOptions = KubeApiWatchOptions<KubeObject, KubeJsonApiDataFor<KubeObject>>;

const namespaces = ["ns1", "ns2", "ns3"];
const pollIntervalMs = 30_000;
const logger = { debug: noop, error: noop, info: noop, silly: noop, warn: noop } as unknown as Logger;

const objectNamed = (name: string, namespace: string) =>
  new KubeObject({
    apiVersion: "v1",
    kind: "Foo",
    metadata: {
      name,
      resourceVersion: "1",
      uid: `uid-${namespace}-${name}`,
      namespace,
      selfLink: `/x/${namespace}/${name}`,
    },
  });

/** A store of a kind the user may only list and watch namespace by namespace */
const createStore = (context: ClusterContext) => {
  const list = vi.fn(async ({ namespace }: { namespace?: string }) => (namespace ? [objectNamed("a", namespace)] : []));
  const watches: WatchOptions[] = [];
  const api = {
    apiGroup: "",
    apiResource: "secrets",
    kind: "Secret",
    isNamespaced: true,
    apiBase: "/api/v1/secrets",
    list,
    watch: vi.fn((options: WatchOptions) => {
      watches.push(options);

      return noop;
    }),
    getResourceVersion: () => "1",
    setResourceVersion: noop,
  } as unknown as KubeApi<KubeObject>;
  const store = new KubeObjectStore<KubeObject>({ context, logger }, api);
  const openWatches = () =>
    watches
      .filter(({ abortController }) => !abortController?.signal.aborted)
      .map(({ namespace }) => namespace)
      .sort();

  return { store, list, openWatches };
};

describe("KubeWatchApi with a budget of watches of single namespaces", () => {
  let budget: NamespaceWatchBudget;
  let kubeWatchApi: KubeWatchApi;
  let context: ClusterContext;

  beforeEach(() => {
    vi.useFakeTimers();
    budget = createNamespaceWatchBudget({ limit: 2, pollIntervalMs });
    context = {
      allNamespaces: namespaces,
      contextNamespaces: namespaces,
      hasSelectedAll: true,
      isLoadingAll: (selected) => namespaces.every((namespace) => selected.includes(namespace)),
      isGlobalListEnabled: () => false,
      isGlobalWatchEnabled: () => false,
      namespaceWatchBudget: budget,
    };
    kubeWatchApi = new KubeWatchApi({ clusterContext: context, logger });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("keeps the watches of a background subscription's namespaces for the lists on screen, and lists them again instead", async () => {
    const { store, list, openWatches } = createStore(context);

    kubeWatchApi.subscribeStores([store], { background: true });
    await settle();

    expect(openWatches()).toEqual([]);
    expect(budget.polledCount(true)).toBe(3);

    list.mockClear();
    await vi.advanceTimersByTimeAsync(pollIntervalMs);

    expect(list.mock.calls.map(([options]) => options.namespace).sort()).toEqual(namespaces);
  });

  it("gives a list on screen that arrives after the background checks the watches, without listing again", async () => {
    const background = createStore(context);
    const onScreen = createStore(context);

    kubeWatchApi.subscribeStores([background.store], { background: true });
    kubeWatchApi.subscribeStores([onScreen.store], { background: true });
    await settle();
    onScreen.list.mockClear();

    const unsubscribe = kubeWatchApi.subscribeStores([onScreen.store]);

    await settle();

    expect(onScreen.openWatches()).toEqual(["ns1", "ns2"]);
    expect(background.openWatches()).toEqual([]);
    expect(onScreen.list).not.toHaveBeenCalled();
    // The namespace past the budget on screen, and those of the background store
    expect(budget.polledCount(false)).toBe(1);
    expect(budget.polledCount(true)).toBe(3);

    unsubscribe();
    await settle();

    // The checks go on, in the background, and the watches are free for the next list on screen
    expect(onScreen.openWatches()).toEqual([]);
    expect(budget.polledCount(false)).toBe(0);
    expect(budget.polledCount(true)).toBe(6);

    kubeWatchApi.subscribeStores([background.store]);
    await settle();

    expect(background.openWatches()).toEqual(["ns1", "ns2"]);
  });

  it("does the same for subscriptions of given namespaces", async () => {
    const { store, openWatches } = createStore(context);

    kubeWatchApi.subscribeStores([store], { namespaces, background: true });
    await settle();

    expect(openWatches()).toEqual([]);

    const unsubscribe = kubeWatchApi.subscribeStores([store], { namespaces });

    await settle();

    expect(openWatches()).toEqual(["ns1", "ns2"]);

    unsubscribe();
    await settle();

    expect(openWatches()).toEqual([]);
    expect(budget.polledCount(true)).toBe(3);
  });

  it("gives the watches of a store back while it lingers with nothing on screen", async () => {
    const { store, openWatches } = createStore(context);

    const unsubscribe = kubeWatchApi.subscribeStores([store]);

    await settle();

    expect(openWatches()).toEqual(["ns1", "ns2"]);

    unsubscribe();
    await settle();

    expect(openWatches()).toEqual([]);
    expect(budget.polledCount(true)).toBe(3);

    // A list on screen that comes back watches again
    kubeWatchApi.subscribeStores([store]);
    await settle();

    expect(openWatches()).toEqual(["ns1", "ns2"]);

    await vi.advanceTimersByTimeAsync(storeLingerMs);
  });
});
