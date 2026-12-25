/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { KubeStatus, Node, Pod } from "@freelensapp/kube-object";
import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { act } from "@testing-library/react";
import { observable, runInAction } from "mobx";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import requestAllNodeMetricsInjectable from "../../../common/k8s-api/endpoints/metrics.api/request-metrics-for-all-nodes.injectable";
import isTableColumnHiddenInjectable from "../../../features/user-preferences/common/is-table-column-hidden.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import watchReconnectInjectable from "../../k8s/watch-reconnect/watch-reconnect.injectable";
import { KubeWatchApi } from "../../kube-watch-api/kube-watch-api";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import { renderFor } from "../test-utils/renderFor";
import podStoreInjectable from "../workloads-pods/store.injectable";
import { NodeDetails } from "./details";
import { NodesRoute } from "./route";
import nodeStoreInjectable from "./store.injectable";

import type { PodApi } from "@freelensapp/kube-api";
import type { Logger } from "@freelensapp/logger";

import type { IObservableValue } from "mobx";
import type { Mock } from "vitest";

import type { SubscribeStores } from "../../kube-watch-api/kube-watch-api";
import type { DiRender } from "../test-utils/renderFor";
import type { PodStore } from "../workloads-pods/store";

const allNamespaces = ["default", "kube-system"];

const node = new Node({
  apiVersion: "v1",
  kind: "Node",
  metadata: { name: "node-1", resourceVersion: "1", uid: "node-1", selfLink: "/api/v1/nodes/node-1" },
  spec: {},
  status: { allocatable: { pods: "110" } } as Node["status"],
});

const pods = allNamespaces.map(
  (namespace) =>
    new Pod({
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: `pod-in-${namespace}`,
        namespace,
        resourceVersion: "1",
        uid: `pod-in-${namespace}`,
        selfLink: `/api/v1/namespaces/${namespace}/pods/pod-in-${namespace}`,
      },
      spec: { nodeName: "node-1" } as Pod["spec"],
      status: { phase: "Running" } as Pod["status"],
    }),
);

describe("the pod lists of the nodes view", () => {
  let selected: IObservableValue<string[]>;
  let isGlobalWatchEnabled: boolean;
  let hasAccessibleNamespaces: boolean;
  let listPods: Mock<PodApi["list"]>;
  let watchPods: Mock<PodApi["watch"]>;
  let showErrorNotification: Mock;
  let render: DiRender;
  let podStore: PodStore;
  let subscribeStores: SubscribeStores;

  const mount = async (ui: React.ReactElement) => {
    const result = render(ui);

    await act(async () => {});

    return result;
  };

  beforeEach(() => {
    const di = getDiForUnitTesting();
    const logger = { debug: vi.fn(), error: vi.fn(), info: vi.fn(), silly: vi.fn(), warn: vi.fn() } satisfies Logger;
    const clusterContext = {
      allNamespaces,
      get contextNamespaces() {
        return selected.get();
      },
      get hasSelectedAll() {
        return !hasAccessibleNamespaces && selected.get().length === allNamespaces.length;
      },
      isLoadingAll: (namespaces: string[]) => !hasAccessibleNamespaces && namespaces.length === allNamespaces.length,
      isGlobalWatchEnabled: () => isGlobalWatchEnabled,
      isGlobalListEnabled: () => !hasAccessibleNamespaces,
    };

    selected = observable.box(allNamespaces, { deep: false });
    isGlobalWatchEnabled = true;
    hasAccessibleNamespaces = false;
    showErrorNotification = vi.fn();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(isTableColumnHiddenInjectable, () => () => false);
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path-to-a-kubeconfig",
        }),
    );
    di.override(kubeSelectedUrlParamInjectable, () => ({ get: () => "path" }));
    di.override(toggleKubeDetailsPaneInjectable, () => null);
    di.override(watchReconnectInjectable, () => ({
      schedule: () => () => {},
      connected: () => {},
      wake: () => {},
      isClusterUnreachable: false,
    }));
    di.override(requestAllNodeMetricsInjectable, () => async () => ({}) as never);
    di.override(showErrorNotificationInjectable, () => showErrorNotification);
    di.override(clusterFrameContextForNamespacedResourcesInjectable, () => clusterContext);
    ({ subscribeStores } = new KubeWatchApi({ clusterContext, logger }));
    di.override(subscribeStoresInjectable, () => subscribeStores);

    podStore = di.inject(podStoreInjectable);
    const nodeStore = di.inject(nodeStoreInjectable);

    listPods = vi.spyOn(podStore.api, "list") as typeof listPods;
    listPods.mockImplementation(async ({ namespace } = {}) =>
      pods.filter((pod) => !namespace || pod.getNs() === namespace),
    );
    watchPods = vi.spyOn(podStore.api, "watch") as typeof watchPods;
    watchPods.mockReturnValue(() => {});
    vi.spyOn(podStore.api, "getResourceVersion").mockReturnValue("1");
    podStore.loadKubeMetrics = async () => {};
    nodeStore.loadKubeMetrics = async () => {};
    vi.spyOn(nodeStore.api, "list").mockResolvedValue([node]);
    vi.spyOn(nodeStore.api, "watch").mockReturnValue(() => {});

    // The list measures the text of the columns that fit their content, which jsdom cannot
    vi.stubGlobal("requestAnimationFrame", () => 0);

    render = renderFor(di);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists the pods once when every namespace is selected", async () => {
    const { getByText } = await mount(<NodesRoute />);

    expect(getByText("2 / 110")).toBeInTheDocument();
    expect(listPods).toHaveBeenCalledTimes(1);
  });

  it("lists no pods again for the details of a node opened from the list", async () => {
    await mount(<NodesRoute />);
    listPods.mockClear();
    const { container } = await mount(<NodeDetails object={node} />);

    expect(container).toHaveTextContent("pod-in-kube-system");
    expect(listPods).not.toHaveBeenCalled();
    expect(watchPods).toHaveBeenCalledTimes(1);
  });

  it("lists no pods again for the details of a node when each accessible namespace is watched", async () => {
    isGlobalWatchEnabled = false;
    hasAccessibleNamespaces = true;
    await mount(<NodesRoute />);

    expect(listPods.mock.calls.map(([options]) => options?.namespace)).toEqual(allNamespaces);

    listPods.mockClear();
    const { container } = await mount(<NodeDetails object={node} />);

    expect(container).toHaveTextContent("pod-in-kube-system");
    expect(listPods).not.toHaveBeenCalled();
    expect(watchPods.mock.calls.map(([options]) => options?.namespace)).toEqual(allNamespaces);
  });

  it("lists the pods again for the details of a node when the last list failed", async () => {
    listPods.mockRejectedValueOnce(new Error("some-error"));
    const { getByText } = await mount(<NodesRoute />);
    const { container } = await mount(<NodeDetails object={node} />);

    expect(container).toHaveTextContent("pod-in-kube-system");
    expect(getByText("2 / 110")).toBeInTheDocument();
    expect(listPods).toHaveBeenCalledTimes(2);
  });

  it("counts the pods of every namespace when only some are selected", async () => {
    runInAction(() => selected.set(["default"]));
    const { getByText } = await mount(<NodesRoute />);

    expect(getByText("2 / 110")).toBeInTheDocument();
    expect(listPods).toHaveBeenCalledTimes(1);

    const { container } = await mount(<NodeDetails object={node} />);

    expect(container).toHaveTextContent("pod-in-kube-system");
    expect(listPods).toHaveBeenCalledTimes(1);
    expect(watchPods).toHaveBeenCalledTimes(1);
  });

  it("goes on watching the pods of every namespace when fewer are selected while the view is open", async () => {
    const { getByText } = await mount(<NodesRoute />);

    listPods.mockResolvedValue(pods.slice(0, 1));
    await act(async () => runInAction(() => selected.set(["default"])));

    expect(getByText("1 / 110")).toBeInTheDocument();
    expect(watchPods.mock.lastCall?.[0]).toMatchObject({ namespace: "" });
    expect(watchPods.mock.lastCall?.[0]?.abortController?.signal.aborted).toBe(false);
  });

  it.each([
    ["every namespace is", allNamespaces],
    ["only some namespaces are", ["default"]],
  ])("lists the pods with a signal while %s selected", async (_, namespaces) => {
    runInAction(() => selected.set(namespaces));
    listPods.mockReturnValue(new Promise(() => {}));
    await mount(<NodesRoute />);

    expect(listPods.mock.calls.map(([options]) => options?.reqInit?.signal?.aborted)).toEqual([false]);
  });

  it("aborts the list of the pods when the view is left while only some namespaces are selected", async () => {
    runInAction(() => selected.set(["default"]));
    listPods.mockReturnValue(new Promise(() => {}));
    const { unmount } = await mount(<NodesRoute />);

    unmount();

    expect(listPods.mock.calls.map(([options]) => options?.reqInit?.signal?.aborted)).toEqual([true]);
  });

  it("notifies of a list of the pods that fails", async () => {
    listPods.mockRejectedValue(new Error("some-error"));
    await mount(<NodesRoute />);

    expect(showErrorNotification).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Can not load Pods."));
  });

  describe("after the Cluster page, which does not ask for failures, has started the watch of the pods", () => {
    const visitClusterPage = async () => {
      const leave = subscribeStores([podStore]);

      await act(async () => {});
      leave();
    };

    it("notifies of a list of the pods that fails", async () => {
      listPods.mockRejectedValue(new Error("some-error"));
      await visitClusterPage();
      await mount(<NodesRoute />);

      expect(showErrorNotification).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Can not load Pods."));
    });

    it("shows the pods of the other namespaces, and no spinner, when the list of one fails", async () => {
      isGlobalWatchEnabled = false;
      hasAccessibleNamespaces = true;
      listPods.mockImplementation(async ({ namespace } = {}) => {
        if (namespace === "kube-system") {
          throw new Error("some-error");
        }

        return pods.filter((pod) => pod.getNs() === namespace);
      });
      await visitClusterPage();
      const { container } = await mount(<NodeDetails object={node} />);

      expect(container).toHaveTextContent("pod-in-default");
      expect(container.querySelector(".Spinner")).not.toBeInTheDocument();
      expect(showErrorNotification).toHaveBeenCalledTimes(1);
    });
  });

  it("counts the pods of every namespace after the watch of the pods has expired while only some are selected", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      runInAction(() => selected.set(["default"]));
      const { getByText } = await mount(<NodesRoute />);

      watchPods.mock.lastCall?.[0]?.callback?.(
        null,
        new KubeStatus({ kind: "Status", apiVersion: "v1", code: 410, status: "Failure" } as never),
      );
      await act(() => vi.advanceTimersByTimeAsync(1500));

      expect(listPods).toHaveBeenCalledTimes(2);
      expect(watchPods).toHaveBeenCalledTimes(2);
      expect(getByText("2 / 110")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the pods of the selected namespace to the Pods list when it is left before the pods are listed", async () => {
    runInAction(() => selected.set(["kube-system"]));
    subscribeStores([podStore])();
    await act(async () => {});
    listPods.mockImplementation(async ({ onPage } = {}) => {
      onPage?.({ items: pods.slice(0, 1), loaded: 1, remainingItemCount: 1, resourceVersion: "2", done: false });

      return new Promise(() => {});
    });
    const { unmount } = await mount(<NodesRoute />);

    expect(podStore.items).toHaveLength(2);
    unmount();
    subscribeStores([podStore]);
    await act(async () => {});

    expect(podStore.contextItems.map((pod) => pod.getName())).toEqual(["pod-in-kube-system"]);
  });

  it("shows no pods of a node while only the namespace of another object is loaded", async () => {
    subscribeStores([podStore], { namespaces: ["default"] })();
    await act(async () => {});
    expect(podStore.isLoaded).toBe(true);

    let finish: (pods: Pod[]) => void = () => {};

    listPods.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { container } = await mount(<NodeDetails object={node} />);

    expect(container).not.toHaveTextContent("pod-in-default");
    expect(container.querySelector(".Spinner")).toBeInTheDocument();

    await act(async () => finish(pods));

    expect(container).toHaveTextContent("pod-in-default");
    expect(container).toHaveTextContent("pod-in-kube-system");
  });
});
