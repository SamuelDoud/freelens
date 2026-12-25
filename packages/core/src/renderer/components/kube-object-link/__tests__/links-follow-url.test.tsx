/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ClusterRoleBinding, KubeObject } from "@freelensapp/kube-object";
import { act, fireEvent } from "@testing-library/react";
import { computed, runInAction } from "mobx";
import { beforeEach, describe, expect, it } from "vitest";
import appPathsStateInjectable from "../../../../common/app-paths/app-paths-state.injectable";
import directoryForKubeConfigsInjectable from "../../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../../common/cluster/cluster";
import isTableColumnHiddenInjectable from "../../../../features/user-preferences/common/is-table-column-hidden.injectable";
import hostedClusterInjectable from "../../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import watchReconnectInjectable from "../../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../../kube-watch-api/subscribe-stores.injectable";
import siblingTabsInjectable from "../../../routes/sibling-tabs.injectable";
import storesAndApisCanBeCreatedInjectable from "../../../stores-apis-can-be-created.injectable";
import searchUrlPageParamInjectable from "../../input/search-url-page-param.injectable";
import { renderFor } from "../../test-utils/renderFor";
import clusterRoleBindingStoreInjectable from "../../user-management/cluster-role-bindings/store.injectable";
import { ClusterRoleBindings } from "../../user-management/cluster-role-bindings/view";
import * as links from "../index";

import type { ComponentType } from "react";

import type { PageParam } from "../../../navigation/page-param";
import type { DiRender } from "../../test-utils/renderFor";

const makeBinding = (name: string) =>
  new ClusterRoleBinding({
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "ClusterRoleBinding",
    metadata: {
      name,
      uid: name,
      resourceVersion: "1",
      selfLink: `/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/${name}`,
    },
    roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: `role-of-${name}` },
  });

// A link keeps the parameters of the current URL, so it has to change with them, whether its parent renders or not.
describe("links to kube objects follow the URL", () => {
  let search: PageParam<string>;
  let render: DiRender;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(isTableColumnHiddenInjectable, () => () => false);
    di.override(subscribeStoresInjectable, () => () => () => {});
    di.override(siblingTabsInjectable, () => computed(() => []));
    di.override(appPathsStateInjectable, () => ({ get: () => ({}) }));
    di.override(watchReconnectInjectable, () => ({
      schedule: () => () => {},
      connected: () => {},
      wake: () => {},
      isClusterUnreachable: false,
    }));
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path-to-a-kubeconfig",
          accessibleNamespaces: ["default"],
        }),
    );

    const store = di.inject(clusterRoleBindingStoreInjectable);

    runInAction(() => {
      store.items.replace(["abc-1", "abc-2", "xyz"].map(makeBinding));
      store.isLoaded = true;
    });

    search = di.inject(searchUrlPageParamInjectable);
    render = renderFor(di);
  });

  it.each(Object.entries(links))("%s", (_, component) => {
    const Link = component as ComponentType<Record<string, unknown>>;
    const { container } = render(
      <Link
        name="some-name"
        namespace="some-namespace"
        object={
          new KubeObject({
            apiVersion: "v1",
            kind: "Pod",
            metadata: { name: "some-pod", uid: "some-pod", resourceVersion: "1", selfLink: "/api/v1/pods/some-pod" },
          })
        }
        objectRef={{ apiVersion: "v1", kind: "Node", name: "some-name" }}
      />,
    );
    const href = () => container.querySelector("a")?.getAttribute("href");

    expect(href()).toMatch(/^\/\?kube-details=/);

    act(() => search.set("abc"));

    expect(href()).toMatch(/^\/\?search=abc&kube-details=/);
  });

  it("keeps the search of a list when a link in one of its rows is clicked", () => {
    const { container } = render(<ClusterRoleBindings />);

    act(() => search.set("abc"));
    fireEvent.click(container.querySelector(".VirtualList .TableRow a")!);

    expect(search.get()).toBe("abc");
    expect(container.querySelectorAll(".VirtualList .TableRow")).toHaveLength(2);
  });
});
