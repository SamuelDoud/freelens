/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Namespace, Pod } from "@freelensapp/kube-object";
import { flushPromises } from "@freelensapp/test-utils";
import { noop } from "@freelensapp/utilities";
import { computed, observe, reaction, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import directoryForKubeConfigsInjectable from "../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../common/cluster/cluster";
import requestListHelmReleasesInjectable from "../../features/helm-releases/renderer/request-list-helm-releases.injectable";
import releaseObjectsInjectable from "../components/helm-releases/release-objects/release-objects.injectable";
import releasesInjectable from "../components/helm-releases/releases.injectable";
import { NamespaceSelect } from "../components/namespaces/namespace-select";
import { NamespaceSelectFilter } from "../components/namespaces/namespace-select-filter";
import namespaceStoreInjectable from "../components/namespaces/store.injectable";
import { renderFor } from "../components/test-utils/renderFor";
import podStoreInjectable from "../components/workloads-pods/store.injectable";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import subscribeStoresInjectable from "../kube-watch-api/subscribe-stores.injectable";
import storesAndApisCanBeCreatedInjectable from "../stores-apis-can-be-created.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "./for-namespaced-resources.injectable";
import hostedClusterInjectable from "./hosted-cluster.injectable";
import hostedClusterIdInjectable from "./hosted-cluster-id.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

import type { DiRender } from "../components/test-utils/renderFor";
import type { SubscribableStore } from "../kube-watch-api/kube-watch-api";
import type { ClusterContext } from "./cluster-frame-context";

describe("the namespaces of a cluster with accessible namespaces", () => {
  let di: DiContainer;
  let cluster: Cluster;
  let render: DiRender;
  let loadAll: ReturnType<typeof vi.fn<SubscribableStore["loadAll"]>>;
  let onNamespacesChange: ReturnType<typeof vi.fn<() => void>>;
  let unsubscribe: () => void;
  let stopObserving: () => void;

  // What a frame gets each time main has seen a connected cluster, every 30 seconds
  const syncCluster = (accessibleNamespaces: string[], lastSeen = new Date().toJSON()) =>
    cluster.updateModel({ ...cluster.toJSON(), accessibleNamespaces, metadata: { lastSeen } });

  const loadedNamespaces = () => loadAll.mock.calls.map(([params]) => params?.namespaces);

  beforeEach(() => {
    di = getDiForUnitTesting();

    di.unoverride(subscribeStoresInjectable);
    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);

    cluster = new Cluster({
      id: "some-cluster-id",
      contextName: "some-context-name",
      kubeConfigPath: "/some-path-to-a-kubeconfig",
      accessibleNamespaces: ["test-1", "test-2", "test-3"],
    });
    di.override(hostedClusterInjectable, () => cluster);
    di.override(hostedClusterIdInjectable, () => cluster.id);

    render = renderFor(di);
    loadAll = vi.fn(async () => undefined);
    unsubscribe = di.inject(subscribeStoresInjectable)([
      {
        api: { isNamespaced: true, apiBase: "/api/v1/pods", kind: "Pod" },
        loadAll,
        subscribe: () => noop,
      },
    ]);

    // The lists and the Helm releases read the array, and start again for another one
    const context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);

    onNamespacesChange = vi.fn();
    stopObserving = reaction(
      () => context.contextNamespaces,
      () => onNamespacesChange(),
    );
  });

  afterEach(() => {
    stopObserving();
    unsubscribe();
  });

  it("loads a store once when the cluster is synced with the same namespaces", () => {
    syncCluster(["test-1", "test-2", "test-3"], "2026-01-01T00:00:00.000Z");
    syncCluster(["test-1", "test-2", "test-3"], "2026-01-01T00:00:30.000Z");

    expect(loadedNamespaces()).toEqual([["test-1", "test-2", "test-3"]]);
    expect(onNamespacesChange).not.toHaveBeenCalled();
  });

  it("loads an accessible namespace that is added", () => {
    syncCluster(["test-1", "test-2", "test-3", "test-4"]);

    expect(loadedNamespaces()).toEqual([["test-1", "test-2", "test-3"], ["test-4"]]);
  });

  it("does not load a store again after the namespace filter has moved the selected namespace to the top", () => {
    const result = render(<NamespaceSelectFilter id="namespace-select-filter" />);

    for (const option of ["test-3", "All Namespaces"]) {
      result.getByTestId("namespace-select-filter").click();
      result.getByText(option).click();
    }

    loadAll.mockClear();
    onNamespacesChange.mockClear();

    syncCluster(["test-1", "test-2", "test-3"]);

    expect(loadedNamespaces()).toEqual([]);
    expect(onNamespacesChange).not.toHaveBeenCalled();
  });

  it("does not load a store again after a select has sorted its options", () => {
    render(<NamespaceSelect value="test-1" onChange={noop} sort={(left, right) => right.localeCompare(left)} />);

    syncCluster(["test-1", "test-2", "test-3"]);

    expect(loadedNamespaces()).toEqual([["test-1", "test-2", "test-3"]]);
    expect(onNamespacesChange).not.toHaveBeenCalled();
  });

  it("lists the Helm releases once when the cluster is synced with the same namespaces", async () => {
    const requestListHelmReleases = vi.fn(async () => ({ callWasSuccessful: true as const, response: [] }));

    di.override(releaseObjectsInjectable, () => computed(() => []) as never);
    di.override(requestListHelmReleasesInjectable, () => requestListHelmReleases);

    const stop = observe(di.inject(releasesInjectable).value, noop);

    syncCluster(["test-1", "test-2", "test-3"], "2026-01-01T00:00:00.000Z");
    await flushPromises();

    expect(requestListHelmReleases).toHaveBeenCalledTimes(3);
    stop();
  });

  it("does not filter the items of a list again when only the labels of a namespace change", () => {
    const namespaceOf = (name: string, labels: Record<string, string> = {}) =>
      new Namespace({
        apiVersion: "v1",
        kind: "Namespace",
        metadata: { name, uid: name, resourceVersion: "1", selfLink: `/api/v1/namespaces/${name}`, labels },
      });
    const namespaceStore = di.inject(namespaceStoreInjectable);
    const podStore = di.inject(podStoreInjectable);
    const onItems = vi.fn();

    syncCluster([]);
    runInAction(() => {
      namespaceStore.items.replace([namespaceOf("test-1"), namespaceOf("test-2")]);
      podStore.items.replace([
        new Pod({
          apiVersion: "v1",
          kind: "Pod",
          metadata: {
            name: "some-pod",
            namespace: "test-1",
            uid: "some-pod",
            resourceVersion: "1",
            selfLink: "/api/v1/namespaces/test-1/pods/some-pod",
          },
        }),
      ]);
    });

    const stop = reaction(() => podStore.contextItems, onItems);

    runInAction(() => namespaceStore.items.replace([namespaceOf("test-1", { team: "a" }), namespaceOf("test-2")]));
    expect(onItems).not.toHaveBeenCalled();

    runInAction(() => namespaceStore.items.replace([namespaceOf("test-2")]));
    expect(onItems).toHaveBeenCalledExactlyOnceWith([], expect.anything(), expect.anything());
    stop();
  });
});

describe("cluster frame context for namespaced resources", () => {
  const allNamespaces = Array.from({ length: 100 }, (_, index) => `namespace-${index}`);
  let context: ClusterContext;

  beforeEach(() => {
    const di = getDiForUnitTesting();
    const cluster = new Cluster({
      contextName: "some-context-name",
      id: "some-cluster-id",
      kubeConfigPath: "/some-path-to-a-kubeconfig",
    });

    runInAction(() => cluster.allowedNamespaces.replace(allNamespaces));

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(hostedClusterInjectable, () => cluster);

    context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
  });

  it("is loading all with all namespaces, in any order", () => {
    expect(context.isLoadingAll([...allNamespaces].reverse())).toBe(true);
  });

  it("is not loading all when a namespace is missing", () => {
    expect(context.isLoadingAll(allNamespaces.slice(1))).toBe(false);
  });

  it("reads each of the namespaces to load once", () => {
    let reads = 0;
    const namespaces = new Proxy(allNamespaces, {
      get: (target, key) => {
        if (typeof key === "string" && /^\d+$/.test(key)) {
          reads++;
        }

        return Reflect.get(target, key);
      },
    });

    expect(context.isLoadingAll(namespaces)).toBe(true);
    expect(reads).toBe(allNamespaces.length);
  });
});
