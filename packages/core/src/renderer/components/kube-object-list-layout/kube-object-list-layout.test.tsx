/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Pod } from "@freelensapp/kube-object";
import { act, fireEvent, screen } from "@testing-library/react";
import { observable, reaction, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KubeObject } from "@freelensapp/kube-object";

import type { DiContainer } from "@ogre-tools/injectable";
import type { Mock } from "vitest";
import "@testing-library/jest-dom/vitest";

import { podListLayoutColumnInjectionToken } from "@freelensapp/list-layout";
import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import appPathsStateInjectable from "../../../common/app-paths/app-paths-state.injectable";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import styles from "../../../features/change-records/renderer/change-records.module.scss";
import changeSettingsInjectable from "../../../features/change-records/renderer/change-settings.injectable";
import changeKubeAccessInjectable from "../../../features/change-records/renderer/kube-access.injectable";
import { LeaseLocks } from "../../../features/change-records/renderer/lease-locks";
import { fakeApiServer } from "../../../features/change-records/renderer/test-utils/fake-api-server";
import isTableColumnHiddenInjectable from "../../../features/user-preferences/common/is-table-column-hidden.injectable";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import watchReconnectInjectable from "../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import { ConfirmDialog } from "../confirm-dialog";
import openConfirmDialogInjectable from "../confirm-dialog/open.injectable";
import searchUrlPageParamInjectable from "../input/search-url-page-param.injectable";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import kubeObjectDeleteServiceInjectable from "../kube-object-menu/kube-object-delete-service.injectable";
import { renderFor } from "../test-utils/renderFor";
import podStoreInjectable from "../workloads-pods/store.injectable";
import { KubeObjectListLayout } from "./index";

import type { RenderResult } from "@testing-library/react";
import type { IObservableValue } from "mobx";

import type { ChangeSettings } from "../../../features/change-records/renderer/change-settings.injectable";
import type { DiRender } from "../test-utils/renderFor";
import type { PodStore } from "../workloads-pods/store";

describe("kube-object-list-layout", () => {
  let unreachable: IObservableValue<boolean>;
  let di: DiContainer;
  let render: DiRender;
  let podStore: PodStore;
  const selectedPath = observable.box("path");

  beforeEach(() => {
    selectedPath.set("path");
    di = getDiForUnitTesting();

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

    render = renderFor(di);

    di.override(subscribeStoresInjectable, () => vi.fn().mockImplementation(() => vi.fn()));
    di.override(kubeSelectedUrlParamInjectable, () => ({
      get: () => selectedPath.get(),
    }));
    di.override(toggleKubeDetailsPaneInjectable, () => null);
    di.override(appPathsStateInjectable, () => ({
      get: () => ({}),
    }));

    unreachable = observable.box(false);
    di.override(watchReconnectInjectable, () => ({
      schedule: () => () => {},
      connected: () => {},
      wake: () => {},
      get isClusterUnreachable() {
        return unreachable.get();
      },
    }));

    podStore = di.inject(podStoreInjectable);
  });

  describe("given pod store", () => {
    let result: RenderResult;

    it("renders", () => {
      result = render(
        <div>
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            tableId="workloads_pods"
            isConfigurable
            renderHeaderTitle="Pods"
            renderTableContents={(pod) => [<div key={pod.getName()}>{pod.getName()}</div>]}
            columns={di.injectMany(podListLayoutColumnInjectionToken)}
          />
        </div>,
      );

      expect(result.baseElement).toMatchSnapshot();
    });

    it("shows a text title of a column in a tooltip, and leaves any other title as it is", () => {
      result = render(
        <div>
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            tableId="workloads_pods"
            renderHeaderTitle="Pods"
            sortingCallbacks={{ lastSeen: (pod) => pod.getName() }}
            renderTableHeader={[
              { title: "Last Seen", id: "lastSeen", sortBy: "lastSeen" },
              { title: <span className="custom-title">Custom</span>, id: "custom" },
            ]}
            renderTableContents={(pod) => [pod.getName(), pod.getName()]}
          />
        </div>,
      );

      // The unit tests replace withTooltip with a mock that renders the
      // content of the tooltip right after the badge of WithTooltip.
      const lastSeen = result.container.querySelector('.TableHead .TableCell[id="lastSeen"]');
      const custom = result.container.querySelector('.TableHead .TableCell[id="custom"]');

      expect(lastSeen?.querySelector(".badge")).toHaveTextContent("Last Seen");
      expect(lastSeen?.querySelector(".badge")?.nextElementSibling).toHaveTextContent("Last Seen");
      expect(lastSeen?.querySelector(".sortIcon")).toBeInTheDocument();
      expect(lastSeen?.querySelector(".resize-handle")).toBeInTheDocument();
      expect(custom?.querySelector(".custom-title")).toBeInTheDocument();
      expect(custom?.querySelector(".badge")).toBeNull();
    });

    describe("given resourcename", () => {
      it("uses resourcename in search placeholder", () => {
        result = render(
          <div>
            <KubeObjectListLayout
              className="Pods"
              store={podStore}
              tableId="workloads_pods"
              isConfigurable
              renderHeaderTitle="Pods"
              renderTableContents={(pod) => [<div key={pod.getName()}>{pod.getName()}</div>]}
              resourceName="My Custom Items"
              searchFilters={[() => null]}
            />
          </div>,
        );

        expect(result.getByPlaceholderText("Search My Custom Items...")).toBeInTheDocument();
      });
    });

    it("does not call the list empty while only the namespace of an object with open details is loaded", () => {
      const result = render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          renderHeaderTitle="Pods"
          renderTableContents={(pod) => [pod.getName()]}
        />,
      );

      act(() =>
        runInAction(() => {
          podStore.loadedPart = new Set(["default"]);
          podStore.isLoaded = true;
        }),
      );
      expect(result.container.querySelector(".Spinner")).toBeInTheDocument();
      expect(result.container).not.toHaveTextContent("Item list is empty");

      act(() => runInAction(() => (podStore.loadedPart = undefined)));
      expect(result.container.querySelector(".Spinner")).not.toBeInTheDocument();
      expect(result.container).toHaveTextContent("Item list is empty");
    });

    it("does not filter the items again when another parameter of the URL changes", () => {
      const search = observable.box("?kube-details=path");
      const filterItems = vi.fn((pods: Pod[]) => pods);

      di.override(kubeSelectedUrlParamInjectable, () => ({
        get: () => new URLSearchParams(search.get()).get("kube-details"),
      }));
      render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          renderHeaderTitle="Pods"
          renderTableContents={(pod) => [pod.getName()]}
          filterItems={[filterItems]}
        />,
      );
      filterItems.mockClear();

      act(() => runInAction(() => search.set("?kube-details=path&search=nginx")));

      expect(filterItems).not.toHaveBeenCalled();
    });

    it("highlights the object of the kube-details parameter, as the store replaces or removes it", () => {
      const search = observable.box("");
      const makePod = (name: string, uid: string) =>
        new Pod({
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name, namespace: "default", uid, resourceVersion: "1", selfLink: `/pods/${name}` },
        });

      di.override(kubeSelectedUrlParamInjectable, () => ({
        get: () => new URLSearchParams(search.get()).get("kube-details") ?? "",
      }));
      runInAction(() => podStore.items.replace([makePod("a", "uid-a"), makePod("b", "uid-b")]));
      const result = render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          items={podStore.items}
          isReady
          virtual={false}
          renderHeaderTitle="Pods"
          renderTableContents={(pod) => [<span key="pod" data-testid="pod">{`${pod.getName()} ${pod.getId()}`}</span>]}
        />,
      );
      const highlighted = () =>
        result.container.querySelector(".TableRow.selected [data-testid=pod]")?.textContent ?? null;

      expect(highlighted()).toBe(null);

      act(() => runInAction(() => search.set("?kube-details=/pods/a")));
      expect(highlighted()).toBe("a uid-a");

      act(() => runInAction(() => search.set("?kube-details=/pods/b&search=b")));
      expect(highlighted()).toBe("b uid-b");

      act(() => runInAction(() => podStore.items.replace([makePod("a", "uid-a"), makePod("b", "uid-b2")])));
      expect(highlighted()).toBe("b uid-b2");

      act(() => runInAction(() => podStore.items.replace([makePod("a", "uid-a")])));
      expect(highlighted()).toBe(null);
    });

    it("looks no object up while no details and no menu are open", () => {
      const makePod = (name: string, resourceVersion: string) =>
        new Pod({
          apiVersion: "v1",
          kind: "Pod",
          metadata: {
            name,
            namespace: "default",
            uid: `uid-${name}`,
            resourceVersion,
            selfLink: `/api/v1/namespaces/default/pods/${name}`,
          },
          spec: { containers: [] },
        });

      di.override(kubeSelectedUrlParamInjectable, () => ({ get: () => "" }));
      runInAction(() => podStore.items.replace([makePod("a", "1"), makePod("b", "1")]));

      // The first lookup after a change indexes every object of the store.
      const getByPath = vi.spyOn(podStore, "getByPath");
      const result = render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          items={podStore.items}
          isReady
          virtual={false}
          renderHeaderTitle="Pods"
          renderTableContents={(pod) => [
            <span key="pod" data-testid="pod">{`${pod.getName()} ${pod.getResourceVersion()}`}</span>,
          ]}
        />,
      );

      act(() => runInAction(() => podStore.items.replace([makePod("a", "2"), makePod("b", "1")])));

      expect(result.queryAllByTestId("pod").map((cell) => cell.textContent)).toEqual(["a 2", "b 1"]);
      expect(getByPath).not.toHaveBeenCalled();

      act(() => result.getByTestId("icon-for-menu-actions-for-kube-object-menu-for-uid-a").click());

      expect(getByPath).toHaveBeenCalledWith("/api/v1/namespaces/default/pods/a");
    });

    it("unselects the pods that are deleted together in one change, and keeps one that is not deleted", async () => {
      const makePod = (name: string) =>
        new Pod({
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name, namespace: "default", uid: name, resourceVersion: "1", selfLink: `/pods/${name}` },
          spec: { containers: [] },
        });
      const deletePod = vi.fn(async (pod: KubeObject) => ({
        outcome: { result: pod.getName() === "refused" ? "failed" : "succeeded" },
      }));
      let removal: Promise<unknown> | undefined;

      di.override(kubeObjectDeleteServiceInjectable, () => ({ delete: deletePod }) as never);
      di.override(openConfirmDialogInjectable, () => ({ ok }) => {
        removal = Promise.resolve(ok?.());
      });
      runInAction(() => {
        podStore.items.replace(["a", "b", "refused", "c"].map(makePod));
        podStore.toggleSelectionAll();
      });

      const { container } = render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          items={podStore.items}
          isReady
          virtual={false}
          renderHeaderTitle="Pods"
          renderTableContents={(pod) => [pod.getName()]}
        />,
      );
      const selections: string[][] = [];
      const stop = reaction(
        () => podStore.selectedItems.map((pod) => pod.getName()),
        (selected) => selections.push(selected),
      );

      await act(async () => {
        fireEvent.click(container.querySelector(".AddRemoveButtons .remove-button")!);
        await removal;
      });
      stop();

      expect(deletePod).toHaveBeenCalledTimes(4);
      expect(selections).toEqual([["refused"]]);
    });

    describe("while the selected pods are deleted", () => {
      const names = (pods: KubeObject[]) => pods.map((pod) => pod.getName());
      let finishDeletion: (result: "succeeded" | "cancelled") => void;
      let deletePod: ReturnType<typeof vi.fn>;
      let showInfo: ReturnType<typeof vi.fn>;

      beforeEach(async () => {
        deletePod = vi.fn(
          () =>
            new Promise((resolve) => {
              finishDeletion = (result) => resolve({ outcome: { result } });
            }),
        );
        showInfo = vi.fn();
        di.override(kubeObjectDeleteServiceInjectable, () => ({ delete: deletePod }) as never);
        di.override(showInfoNotificationInjectable, () => showInfo as never);
        runInAction(() => {
          podStore.items.replace(
            ["a", "b", "c"].map(
              (name) =>
                new Pod({
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: { name, namespace: "default", uid: name, resourceVersion: "1", selfLink: `/pods/${name}` },
                  spec: { containers: [] },
                }),
            ),
          );
          podStore.toggleSelectionAll();
        });

        const { container } = render(
          <>
            <KubeObjectListLayout
              className="Pods"
              store={podStore}
              items={podStore.items}
              isReady
              virtual={false}
              renderHeaderTitle="Pods"
              renderTableContents={(pod) => [pod.getName()]}
            />
            <ConfirmDialog />
          </>,
        );

        act(() => fireEvent.click(container.querySelector(".AddRemoveButtons .remove-button")!));
        await act(async () => screen.getByTestId("confirm").click());
      });

      it("Cancel stops before the next one, keeps the rest selected and says how many were deleted", async () => {
        await act(async () => finishDeletion("succeeded"));
        expect(deletePod).toHaveBeenCalledTimes(2);
        // It says what it does now, and does not go on asking whether to.
        expect(screen.getByTestId("confirmation-dialog")).toHaveTextContent("Removing 3 items…");

        await act(async () => screen.getByText("Cancel").click());
        await act(async () => finishDeletion("succeeded"));

        expect(names(deletePod.mock.calls.map(([pod]) => pod))).toEqual(["a", "b"]);
        expect(names(podStore.selectedItems)).toEqual(["c"]);
        expect(showInfo).toHaveBeenCalledExactlyOnceWith(
          "Cancelled. 2 of 3 items were already removed. The other one was not and is still selected.",
        );
      });

      it("a no to the question about one of them stops there as well", async () => {
        await act(async () => finishDeletion("succeeded"));
        await act(async () => finishDeletion("cancelled"));

        expect(deletePod).toHaveBeenCalledTimes(2);
        expect(names(podStore.selectedItems)).toEqual(["b", "c"]);
        expect(screen.queryByTestId("confirmation-dialog")).toBeNull();
      });
    });

    describe("given the real URL parameters and a search filter", () => {
      const pods = Array.from(
        { length: 10 },
        (_, index) =>
          new Pod({
            apiVersion: "v1",
            kind: "Pod",
            metadata: {
              name: index % 3 === 0 ? `worker-${index}` : `web-${index}`,
              namespace: "default",
              uid: `uid-${index}`,
              resourceVersion: "1",
              selfLink: `/pods/pod-${index}`,
            },
          }),
      );
      let searchFilter: Mock<(pod: Pod) => string>;
      let result: RenderResult;

      beforeEach(() => {
        di.unoverride(kubeSelectedUrlParamInjectable);
        runInAction(() => podStore.items.replace(pods));
        searchFilter = vi.fn((pod: Pod) => pod.getName());
        result = render(
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            items={podStore.items}
            isReady
            virtual={false}
            renderHeaderTitle="Pods"
            searchFilters={[searchFilter]}
            renderTableContents={(pod) => [
              <span key="pod" data-testid="pod">
                {pod.getName()}
              </span>,
            ]}
          />,
        );
      });

      const shownPods = () => result.queryAllByTestId("pod").map((cell) => cell.textContent);

      it("filters each object once per search", () => {
        searchFilter.mockClear();

        act(() => di.inject(searchUrlPageParamInjectable).set("worker"));

        expect(searchFilter).toHaveBeenCalledTimes(pods.length);
        expect(shownPods()).toEqual(["worker-0", "worker-3", "worker-6", "worker-9"]);
      });

      it("filters each object once per change in the store, while a search is active", () => {
        act(() => di.inject(searchUrlPageParamInjectable).set("worker"));
        searchFilter.mockClear();

        act(() => runInAction(() => podStore.items.replace(pods.slice(1))));

        expect(searchFilter).toHaveBeenCalledTimes(pods.length - 1);
        expect(shownPods()).toEqual(["worker-3", "worker-6", "worker-9"]);
      });
    });

    describe("given selectable pods, one of them disabled", () => {
      const pods = ["web-0", "web-1", "web-2", "disabled"].map(
        (name) =>
          new Pod({
            apiVersion: "v1",
            kind: "Pod",
            metadata: {
              name,
              namespace: "default",
              uid: `uid-${name}`,
              resourceVersion: "1",
              selfLink: `/pods/${name}`,
            },
          }),
      );
      let customizeTableRowProps: Mock<(pod: Pod) => { disabled: boolean }>;
      let result: RenderResult;

      beforeEach(() => {
        runInAction(() => podStore.items.replace(pods));
        customizeTableRowProps = vi.fn((pod: Pod) => ({ disabled: pod.getName() === "disabled" }));
        result = render(
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            items={podStore.items}
            isReady
            virtual={false}
            renderHeaderTitle="Pods"
            renderTableHeader={[{ title: "Name" }]}
            renderTableContents={(pod) => [pod.getName()]}
            customizeTableRowProps={customizeTableRowProps}
          />,
        );
      });

      const headerCheckbox = () => result.container.querySelector(".TableHead .TableCell.checkbox") as HTMLElement;
      const isHeaderChecked = () => (headerCheckbox().querySelector("input") as HTMLInputElement).checked;
      const rowCheckboxes = () => [...result.container.querySelectorAll<HTMLElement>(".TableRow .TableCell.checkbox")];
      const checkedRows = () =>
        rowCheckboxes()
          .map((checkbox, index) => ((checkbox.querySelector("input") as HTMLInputElement).checked ? index : -1))
          .filter((index) => index >= 0)
          .map((index) => pods[index].getName());

      it("customizes each row once while nothing is selected, and the checkbox of the head is not checked", () => {
        expect(customizeTableRowProps).toHaveBeenCalledTimes(pods.length);
        expect(isHeaderChecked()).toBe(false);
      });

      it("selects every enabled row from the checkbox of the head, and unselects them again", () => {
        fireEvent.click(headerCheckbox());

        expect(checkedRows()).toEqual(["web-0", "web-1", "web-2"]);
        expect(isHeaderChecked()).toBe(true);

        fireEvent.click(headerCheckbox());

        expect(checkedRows()).toEqual([]);
        expect(isHeaderChecked()).toBe(false);
      });

      it("checks the checkbox of the head once every enabled row is selected one by one", () => {
        const [first, second, third] = rowCheckboxes();

        fireEvent.click(first);
        fireEvent.click(second);

        expect(isHeaderChecked()).toBe(false);

        fireEvent.click(third);

        expect(checkedRows()).toEqual(["web-0", "web-1", "web-2"]);
        expect(isHeaderChecked()).toBe(true);
      });
    });

    describe("while the locks of the cluster are read again and again", () => {
      const refreshMs = 20_000;
      let server: ReturnType<typeof fakeApiServer>;
      let renderTableContents: Mock<(pod: Pod) => string[]>;
      let result: RenderResult;

      beforeEach(async () => {
        vi.useFakeTimers({ now: Date.parse("2026-01-02T10:00:00Z") });
        server = fakeApiServer();
        di.override(changeKubeAccessInjectable, () => server.kube);
        di.override(
          changeSettingsInjectable,
          () => ({ clusterScopedNamespace: () => "default" }) as Partial<ChangeSettings> as ChangeSettings,
        );
        runInAction(() =>
          podStore.items.replace(
            ["web-0", "web-1"].map(
              (name) =>
                new Pod({
                  apiVersion: "v1",
                  kind: "Pod",
                  metadata: {
                    name,
                    namespace: "shop",
                    uid: `uid-${name}`,
                    resourceVersion: "1",
                    selfLink: `/pods/${name}`,
                  },
                }),
            ),
          ),
        );
        renderTableContents = vi.fn((pod: Pod) => [pod.getName()]);
        result = render(
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            items={podStore.items}
            isReady
            virtual={false}
            renderHeaderTitle="Pods"
            renderTableHeader={[{ title: "Name" }]}
            renderTableContents={renderTableContents}
          />,
        );
        await act(() => vi.advanceTimersByTimeAsync(refreshMs));
        renderTableContents.mockClear();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      const lockedRows = () => result.container.querySelectorAll(`.TableRow.${styles.lockedRow}`);

      it("does not render the rows again while no lock changes", async () => {
        server.requests.length = 0;
        await act(() => vi.advanceTimersByTimeAsync(6 * refreshMs));

        expect(server.requests).toHaveLength(6);
        expect(renderTableContents).not.toHaveBeenCalled();
      });

      it("marks the rows once someone locks their namespace", async () => {
        const locks = new LeaseLocks({
          kube: server.kube,
          now: () => Date.now(),
          clusterScopedNamespace: () => "default",
        });

        await locks.take({
          target: { apiVersion: "v1", kind: "Namespace", name: "shop" },
          holder: { user: "alex", via: "user", host: "desk" },
          durationSeconds: 50,
          reason: "",
        });
        expect(lockedRows()).toHaveLength(0);

        await act(() => vi.advanceTimersByTimeAsync(refreshMs));
        expect(lockedRows()).toHaveLength(2);

        await act(() => vi.advanceTimersByTimeAsync(2 * refreshMs));
        expect(lockedRows()).toHaveLength(0);
      });
    });

    describe("given the details of a pod open before the store loads", () => {
      const pods = Array.from(
        { length: 100 },
        (_, index) =>
          new Pod({
            apiVersion: "v1",
            kind: "Pod",
            metadata: {
              name: `pod-${String(index).padStart(3, "0")}`,
              namespace: "default",
              uid: `uid-${index}`,
              resourceVersion: "1",
              selfLink: `/pods/pod-${index}`,
            },
          }),
      );
      let result: RenderResult;

      // The drawer loads the open object on its own, so the store holds it alone until the list loads.
      beforeEach(() => {
        di.override(kubeSelectedUrlParamInjectable, () => ({ get: () => "/pods/pod-80" }));
        runInAction(() => {
          podStore.isLoaded = false;
          podStore.items.replace([pods[80]]);
        });
        result = render(
          <KubeObjectListLayout
            className="Pods"
            store={podStore}
            items={podStore.items}
            renderHeaderTitle="Pods"
            tableProps={{ virtualHeight: 200 }}
            renderTableContents={(pod) => [
              <span key="pod" data-testid="pod">
                {pod.getName()}
              </span>,
            ]}
          />,
        );
      });

      it("scrolls to the pod once the store has loaded", () => {
        act(() =>
          runInAction(() => {
            podStore.items.replace(pods);
            podStore.isLoaded = true;
          }),
        );

        expect(result.queryAllByTestId("pod").map((cell) => cell.textContent)).toContain("pod-080");
      });
    });

    describe("given loads of the store that fail", () => {
      const deniedIn = (namespace: string) => ({
        kind: "Status",
        apiVersion: "v1",
        status: "Failure",
        code: 403,
        reason: "Forbidden",
        message: `pods is forbidden: User "someone" cannot list resource "pods" in the namespace "${namespace}"`,
      });
      const listDenying =
        (...denied: string[]) =>
        async ({ namespace }: { namespace?: string } = {}) => {
          if (namespace !== undefined && denied.includes(namespace)) {
            throw deniedIn(namespace);
          }

          return [];
        };
      let list: Mock;

      const renderPods = (props: { subscribeStores?: boolean } = {}) =>
        render(
          <div>
            <KubeObjectListLayout
              className="Pods"
              store={podStore}
              tableId="workloads_pods"
              renderHeaderTitle="Pods"
              renderTableContents={(pod) => [<div key={pod.getName()}>{pod.getName()}</div>]}
              {...props}
            />
          </div>,
        );
      // As a subscription of another view would load it: the errors are the
      // store's, whoever started the load.
      const loadPods = (namespaces: string[]) =>
        act(async () => {
          await podStore.loadAll({ namespaces, onLoadFailure: () => {} });
        });

      beforeEach(() => {
        list = vi.fn(listDenying("denied", "also-denied"));
        vi.spyOn(podStore.api, "list").mockImplementation(list as typeof podStore.api.list);
      });

      it("shows no warning while the store has no load errors", async () => {
        result = renderPods();
        await loadPods(["default"]);

        expect(result.queryByTestId("kube-object-list-layout-load-errors")).not.toBeInTheDocument();
      });

      it("shows the errors of the store in a warning, as the store has them", async () => {
        result = renderPods();
        await loadPods(["default", "denied", "also-denied"]);

        const warning = result.getByTestId("kube-object-list-layout-load-errors");

        expect(podStore.loadErrors).toHaveLength(2);
        expect(warning).toBeInTheDocument();
        expect(result.container).toHaveTextContent(
          'Failed to load /api/v1/pods: pods is forbidden: User "someone" cannot list resource "pods" in the namespace "denied"',
        );
        expect(result.container).toHaveTextContent(
          'Failed to load /api/v1/pods: pods is forbidden: User "someone" cannot list resource "pods" in the namespace "also-denied"',
        );
      });

      it("hides the warning once a load succeeds", async () => {
        result = renderPods();
        await loadPods(["default", "denied"]);

        expect(result.getByTestId("kube-object-list-layout-load-errors")).toBeInTheDocument();

        await loadPods(["default"]);

        expect(result.queryByTestId("kube-object-list-layout-load-errors")).not.toBeInTheDocument();
      });

      it("shows no warning for a store it does not load itself", async () => {
        result = renderPods({ subscribeStores: false });
        await loadPods(["default", "denied"]);

        expect(podStore.loadErrors).toHaveLength(1);
        expect(result.queryByTestId("kube-object-list-layout-load-errors")).not.toBeInTheDocument();
      });
    });

    describe("given the cluster does not answer", () => {
      const renderPods = () =>
        render(
          <div>
            <KubeObjectListLayout
              className="Pods"
              store={podStore}
              tableId="workloads_pods"
              renderHeaderTitle="Pods"
              renderTableContents={(pod) => [<div key={pod.getName()}>{pod.getName()}</div>]}
            />
          </div>,
        );

      it("shows that the list may be out of date, and hides it once the cluster answers", () => {
        runInAction(() => unreachable.set(true));
        result = renderPods();

        expect(result.getByTestId("kube-object-list-layout-cluster-unreachable")).toBeInTheDocument();

        act(() => runInAction(() => unreachable.set(false)));

        expect(result.queryByTestId("kube-object-list-layout-cluster-unreachable")).not.toBeInTheDocument();
      });
    });
  });

  describe("when the store's items change", () => {
    const makePod = (name: string, resourceVersion = "1") =>
      new Pod({
        apiVersion: "v1",
        kind: "Pod",
        metadata: {
          name,
          resourceVersion,
          uid: name,
          selfLink: `/api/v1/pods/${name}`,
        },
        spec: { containers: [{ name: "c", image: "i" }] },
        status: { phase: "Running" },
      } as unknown as ConstructorParameters<typeof Pod>[0]);

    it("filters and sorts once per change, and not when only the selected item changes", () => {
      const names = ["c", "a", "b"].map((name) => makePod(name));
      const filterItems = vi.fn((items: Pod[]) => items);
      const sortByName = vi.fn((pod: Pod) => pod.getName());

      runInAction(() => {
        podStore.isLoaded = true;
        podStore.items.replace(names);
      });
      selectedPath.set("");

      render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          tableId="workloads_pods"
          renderHeaderTitle="Pods"
          renderTableHeader={[{ title: "Name", className: "name", sortBy: "name", id: "name" }]}
          renderTableContents={(pod) => [pod.getName()]}
          sortingCallbacks={{ name: sortByName }}
          filterItems={[filterItems]}
          tableProps={{ sortByDefault: { sortBy: "name", orderBy: "asc" }, sortSyncWithUrl: false }}
        />,
      );

      expect(sortByName).toHaveBeenCalledTimes(3);

      filterItems.mockClear();
      sortByName.mockClear();
      act(() => {
        runInAction(() => podStore.items.replace([...names, makePod("d")]));
      });

      expect(filterItems).toHaveBeenCalledTimes(1);
      expect(sortByName).toHaveBeenCalledTimes(4);

      filterItems.mockClear();
      sortByName.mockClear();
      act(() => selectedPath.set(names[0].selfLink));

      expect(filterItems).not.toHaveBeenCalled();
      expect(sortByName).not.toHaveBeenCalled();
    });
  });

  describe("select-all checkbox", () => {
    const makePod = (name: string) =>
      new Pod({
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name, resourceVersion: "1", uid: name, selfLink: `/api/v1/pods/${name}` },
        spec: { containers: [{ name: "c", image: "i" }] },
        status: { phase: "Running" },
      } as unknown as ConstructorParameters<typeof Pod>[0]);

    const renderSelectable = (customizeTableRowProps?: (pod: Pod) => { disabled?: boolean }) => {
      const pods = ["a", "b", "c"].map((name) => makePod(name));
      const toggleSelectionAll = vi.spyOn(podStore, "toggleSelectionAll");

      runInAction(() => {
        podStore.isLoaded = true;
        podStore.items.replace(pods);
      });
      selectedPath.set("");

      const result = render(
        <KubeObjectListLayout
          className="Pods"
          store={podStore}
          tableId="workloads_pods"
          renderHeaderTitle="Pods"
          isSelectable
          renderTableHeader={[{ title: "Name", className: "name", id: "name" }]}
          renderTableContents={(pod) => [pod.getName()]}
          customizeTableRowProps={customizeTableRowProps}
        />,
      );

      act(() => {
        (
          result.container.querySelector(".TableHead input[type=checkbox], .TableHead .Checkbox") as HTMLElement
        ).click();
      });

      return { pods, toggleSelectionAll };
    };

    it("selects every item when the layout has no row customization", () => {
      const { pods, toggleSelectionAll } = renderSelectable();

      expect(toggleSelectionAll).toHaveBeenCalledWith(pods);
    });

    it("leaves out the items that the row customization disables", () => {
      const { pods, toggleSelectionAll } = renderSelectable((pod) => ({ disabled: pod.getName() === "b" }));

      expect(toggleSelectionAll).toHaveBeenCalledWith([pods[0], pods[2]]);
    });
  });
});
