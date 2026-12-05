/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { podApiInjectable } from "@freelensapp/kube-api-specifics";
import { Pod } from "@freelensapp/kube-object";
import { getInjectable } from "@ogre-tools/injectable";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { computed, runInAction } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import directoryForTempInjectable from "../../../../common/app-paths/directory-for-temp/directory-for-temp.injectable";
import directoryForUserDataInjectable from "../../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../../common/cluster/cluster";
import apiManagerInjectable from "../../../../common/k8s-api/api-manager/manager.injectable";
import activeEntityIdInjectable from "../../../../renderer/api/catalog/entity/active-entity-id.injectable";
import hostedClusterIdInjectable from "../../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { kubeObjectMenuItemInjectionToken } from "../../../../renderer/components/kube-object-menu/kube-object-menu-item-injection-token";
import { renderFor } from "../../../../renderer/components/test-utils/renderFor";
import { getDiForUnitTesting } from "../../../../renderer/getDiForUnitTesting";
import clustersStateInjectable from "../../../cluster/storage/common/state.injectable";
import { PodRowItem } from "./pod-row-item";
import { PodRowMenu } from "./pod-row-menu";

import type { KubeObject } from "@freelensapp/kube-object";

import type { DiContainer } from "@ogre-tools/injectable";

import type { ApiManager } from "../../../../common/k8s-api/api-manager";
import type { KubeObjectMenuItem } from "../../../../renderer/components/kube-object-menu/kube-object-menu-item-injection-token";
import type { DiRender } from "../../../../renderer/components/test-utils/renderFor";
import type { PodRowCells } from "./pod-row-item";

const rowOf = (status: string) =>
  new PodRowItem([
    1,
    "web-0",
    "shop",
    [],
    0,
    [],
    "node-1",
    "Burstable",
    0,
    status,
    null,
    null,
    null,
    null,
    status,
  ] as unknown as PodRowCells);

const pod = new Pod({
  apiVersion: "v1",
  kind: "Pod",
  metadata: {
    name: "web-0",
    namespace: "shop",
    uid: "uid-1",
    resourceVersion: "1",
    selfLink: "/api/v1/namespaces/shop/pods/web-0",
  },
  spec: { containers: [] },
});

const extensionItemInjectable = getInjectable({
  id: "an-extension-pod-menu-item",
  instantiate: (): KubeObjectMenuItem => ({
    kind: "Pod",
    apiVersions: ["v1"],
    Component: ({ object }: { object: KubeObject }) => <li>Extension item for {object.getName()}</li>,
    enabled: computed(() => true),
    orderNumber: 1,
  }),
  injectionToken: kubeObjectMenuItemInjectionToken,
});

describe("<PodRowMenu />", () => {
  let di: DiContainer;
  let render: DiRender;
  let get: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    di = getDiForUnitTesting();
    get = vi.fn();

    di.override(hostedClusterIdInjectable, () => "some-cluster-id");
    di.override(directoryForUserDataInjectable, () => "/some-directory-for-user-data");
    di.override(directoryForTempInjectable, () => "/some-directory-for-temp");
    di.inject(clustersStateInjectable).set(
      "some-cluster-id",
      new Cluster({ id: "some-cluster-id", contextName: "ctx", kubeConfigPath: "/kubeconfig" }),
    );
    di.override(activeEntityIdInjectable, () => computed(() => "some-cluster-id"));
    di.override(podApiInjectable, () => ({ get }) as never);
    di.override(
      apiManagerInjectable,
      () => ({ getStore: () => ({ getByPath: () => null, remove: vi.fn(), patch: vi.fn() }) }) as unknown as ApiManager,
    );
    runInAction(() => di.register(extensionItemInjectable));
    render = renderFor(di);
  });

  it("asks for nothing until the button is pressed", () => {
    render(<PodRowMenu item={rowOf("Running")} />);

    expect(get).not.toHaveBeenCalled();
  });

  it("loads the pod once and opens the menu of the normal list, with the extensions' items", async () => {
    const user = userEvent.setup();

    get.mockResolvedValue(pod);
    render(<PodRowMenu item={rowOf("Running")} />);
    await user.click(screen.getByTestId("pod-row-menu-for-1"));

    expect(await screen.findAllByText("Force Delete")).not.toHaveLength(0);
    expect(screen.getAllByText("Edit")).not.toHaveLength(0);
    expect(screen.getByText("Extension item for web-0")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toEqual({ name: "web-0", namespace: "shop" });
  });

  it("cancels the request when the button is pressed again before the pod arrived", async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;

    get.mockImplementation((_desc, _query, init: RequestInit) => {
      signal = init.signal ?? undefined;

      return new Promise(() => {});
    });
    render(<PodRowMenu item={rowOf("Running")} />);
    await user.click(screen.getByTestId("pod-row-menu-for-1"));
    await waitFor(() => expect(signal).toBeDefined());
    await user.click(screen.getByTestId("pod-row-menu-for-1"));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryAllByText("Force Delete")).toHaveLength(0);
  });

  it("cancels the request when the row goes", async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;

    get.mockImplementation((_desc, _query, init: RequestInit) => {
      signal = init.signal ?? undefined;

      return new Promise(() => {});
    });

    const { unmount } = render(<PodRowMenu item={rowOf("Running")} />);

    await user.click(screen.getByTestId("pod-row-menu-for-1"));
    await waitFor(() => expect(signal).toBeDefined());
    act(() => unmount());

    expect(signal?.aborted).toBe(true);
  });

  it("leaves the button alone when the pod is gone", async () => {
    const user = userEvent.setup();

    get.mockRejectedValue(new Error("not found"));
    render(<PodRowMenu item={rowOf("Running")} />);
    await user.click(screen.getByTestId("pod-row-menu-for-1"));

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryAllByText("Force Delete")).toHaveLength(0);
    expect(screen.getByTestId("pod-row-menu-for-1")).toBeInTheDocument();
  });
});
