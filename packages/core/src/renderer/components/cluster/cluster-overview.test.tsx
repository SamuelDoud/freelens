/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { KubeEvent } from "@freelensapp/kube-object";
import { clusterOverviewUIBlockInjectionToken } from "@freelensapp/metrics";
import { noop } from "@freelensapp/utilities";
import { getInjectable } from "@ogre-tools/injectable";
import { act, screen } from "@testing-library/react";
import { computed, observable, runInAction } from "mobx";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import enabledMetricsInjectable from "../../api/catalog/entity/metrics-enabled.injectable";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { KubeWatchApi } from "../../kube-watch-api/kube-watch-api";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import activeThemeInjectable from "../../themes/active.injectable";
import { EventStore } from "../events/store";
import eventStoreInjectable from "../events/store.injectable";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import nodeStoreInjectable from "../nodes/store.injectable";
import { renderFor } from "../test-utils/renderFor";
import podStoreInjectable from "../workloads-pods/store.injectable";
import { ClusterOverview } from "./cluster-overview";

import type { KubeApiListOptions, KubeEventApi } from "@freelensapp/kube-api";

import type { RenderResult } from "@testing-library/react";

vi.mock("./cluster-info-strip", () => ({
  ClusterInfoStrip: () => <div data-testid="cluster-info-strip" />,
}));

const metricsBlockInjectable = getInjectable({
  id: "some-cluster-overview-metrics-block",
  instantiate: () => ({
    id: "some-metrics-block",
    Component: () => <div data-testid="cluster-metrics" />,
    orderNumber: 1,
  }),
  injectionToken: clusterOverviewUIBlockInjectionToken,
});

const logger = { debug: noop, error: noop, info: noop, silly: noop, warn: noop };

const warningIn = (namespace: string) =>
  new KubeEvent({
    apiVersion: "v1",
    kind: "Event",
    metadata: {
      name: `failed-${namespace}`,
      namespace,
      resourceVersion: "1",
      uid: `failed-${namespace}-uid`,
      selfLink: `/api/v1/namespaces/${namespace}/events/failed-${namespace}`,
    },
    type: "Warning",
    reason: "FailedCreate",
    involvedObject: {
      apiVersion: "apps/v1",
      kind: "ReplicaSet",
      name: `app-${namespace}`,
      namespace,
      resourceVersion: "1",
      uid: `app-${namespace}-uid`,
      fieldPath: "",
    },
  });

describe("ClusterOverview", () => {
  const allNamespaces = ["default", "kube-system"];
  let result: RenderResult;
  let lists: {
    namespace: string | undefined;
    signal: AbortSignal | null | undefined;
    /** Delivers the first page of a list that goes on */
    page: (warnings: KubeEvent[]) => Promise<void>;
    finish: () => Promise<void>;
    fail: () => Promise<void>;
  }[];
  let watch: ReturnType<typeof vi.fn>;
  let eventStore: EventStore;
  let context: { allNamespaces: string[]; contextNamespaces: string[]; hasSelectedAll: boolean };

  const render = (selectedNamespaces: string[], { areAccessibleNamespaces = false } = {}) => {
    const di = getDiForUnitTesting();

    context = observable({
      allNamespaces,
      contextNamespaces: selectedNamespaces,
      hasSelectedAll: selectedNamespaces.length === allNamespaces.length,
    });

    const clusterContext = Object.assign(context, {
      isLoadingAll: (namespaces: string[]) =>
        !areAccessibleNamespaces && allNamespaces.every((namespace) => namespaces.includes(namespace)),
      isGlobalWatchEnabled: () => true,
      isGlobalListEnabled: () => true,
    });
    const resourceVersions = new Map<string, string>();

    lists = [];
    watch = vi.fn();

    const eventApi = {
      kind: "Event",
      apiBase: "/api/v1/events",
      isNamespaced: true,
      getResourceVersion: (namespace = "") => resourceVersions.get(namespace),
      watch,
      list: ({ namespace, reqInit, onPage }: KubeApiListOptions<KubeEvent> = {}) =>
        new Promise<KubeEvent[]>((resolve, reject) => {
          lists.push({
            namespace,
            signal: reqInit?.signal,
            page: (items) =>
              act(async () => onPage?.({ items, loaded: items.length, remainingItemCount: 1, done: false })),
            finish: () =>
              act(async () => {
                resourceVersions.set(namespace ?? "", "1");
                resolve((namespace ? [namespace] : allNamespaces).map(warningIn));
              }),
            fail: () => act(async () => reject(new Error("some-error"))),
          });
        }),
    } as Partial<KubeEventApi> as KubeEventApi;

    di.override(clusterFrameContextForNamespacedResourcesInjectable, () => clusterContext);
    di.override(subscribeStoresInjectable, () => new KubeWatchApi({ clusterContext, logger }).subscribeStores);
    eventStore = new EventStore({ context: clusterContext, logger, getPodById: () => undefined }, eventApi);
    di.override(eventStoreInjectable, () => eventStore);

    const loadedStore = {
      api: { kind: "Some", apiBase: "/some", isNamespaced: false },
      isLoaded: true,
      items: [] as unknown[],
      loadAll: async () => [],
      subscribe: () => noop,
    };

    di.override(podStoreInjectable, () => loadedStore as never);
    di.override(nodeStoreInjectable, () => loadedStore as never);
    di.override(enabledMetricsInjectable, () => computed(() => true));
    di.override(activeThemeInjectable, () => computed(() => ({ type: "dark" })) as never);
    di.override(apiManagerInjectable, () => ({ lookupApiLink: () => "" }) as never);
    di.override(kubeSelectedUrlParamInjectable, () => ({ get: () => "" }) as never);
    di.override(toggleKubeDetailsPaneInjectable, () => noop);
    runInAction(() => di.register(metricsBlockInjectable));

    result = renderFor(di)(<ClusterOverview />);
  };

  describe("when all namespaces are selected", () => {
    beforeEach(() => {
      render(allNamespaces);
    });

    it("shows the cluster information and the metrics while the events load", () => {
      expect(screen.getByTestId("cluster-info-strip")).toBeInTheDocument();
      expect(screen.getByTestId("cluster-metrics")).toBeInTheDocument();
      expect(result.container.querySelector(".Spinner")).toBeInTheDocument();
      expect(result.container).not.toHaveTextContent("No issues found");
    });

    it("lists the events once", async () => {
      await lists[0].finish();

      expect(result.container).toHaveTextContent("Warnings: 2");
      expect(lists.map(({ namespace }) => namespace)).toEqual([undefined]);
    });
  });

  it("lists the events of each namespace once when all the accessible namespaces are selected", async () => {
    render(allNamespaces, { areAccessibleNamespaces: true });
    await act(async () => {});

    await lists[0].finish();
    await lists[1].finish();

    expect(result.container).toHaveTextContent("Warnings: 2");
    expect(lists.map(({ namespace }) => namespace)).toEqual(allNamespaces);
  });

  describe("when one namespace is selected", () => {
    beforeEach(() => {
      render(["default"]);
    });

    it("lists its events first, and those of all namespaces after them", async () => {
      expect(lists.map(({ namespace }) => namespace)).toEqual(["default"]);

      await lists[0].finish();

      expect(result.container).toHaveTextContent("Warnings: 1");
      expect(lists.map(({ namespace }) => namespace)).toEqual(["default", undefined]);

      await lists[1].finish();

      expect(result.container).toHaveTextContent("Warnings: 2");
      expect(lists).toHaveLength(2);
    });

    it("watches the events of that namespace", async () => {
      await lists[0].finish();

      expect(watch).toHaveBeenCalledTimes(1);
      expect(watch).toHaveBeenCalledWith(expect.objectContaining({ namespace: "default" }));
    });

    it("keeps the issues of that namespace when the list of all namespaces fails", async () => {
      await lists[0].finish();
      await lists[1].fail();

      expect(result.container).toHaveTextContent("Warnings: 1");
    });

    it("keeps the issues of that namespace when the list of all namespaces fails after some of its pages", async () => {
      await lists[0].finish();
      await lists[1].page([warningIn("kube-system")]);
      expect(result.container).toHaveTextContent("Warnings: 2");

      await lists[1].fail();

      expect(result.container).toHaveTextContent("Warnings: 2");
      expect(result.container).toHaveTextContent("ReplicaSet: app-default");
    });

    it("leaves the events of that namespace to the next view when the page is left during the list of all", async () => {
      await lists[0].finish();
      await lists[1].page([warningIn("kube-system")]);
      result.unmount();
      await act(async () => {});

      expect(eventStore.contextItems.map((event) => event.getName())).toEqual(["failed-default"]);
    });

    it("aborts the list of all namespaces when the page is left", async () => {
      await lists[0].finish();

      expect(lists[1].signal?.aborted).toBe(false);

      result.unmount();

      expect(lists[1].signal?.aborted).toBe(true);
    });
  });
});
