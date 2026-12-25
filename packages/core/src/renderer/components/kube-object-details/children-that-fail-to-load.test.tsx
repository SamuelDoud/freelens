/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { Deployment, Pod, ReplicaSet, StatefulSet } from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { act } from "@testing-library/react";
import { Cluster } from "../../../common/cluster/cluster";
import { createNamespaceWatchBudget } from "../../../common/k8s-api/namespace-watch-budget";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import { KubeWatchApi } from "../../kube-watch-api/kube-watch-api";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import { renderFor } from "../test-utils/renderFor";
import { DeploymentDetails } from "../workloads-deployments/deployment-details";
import podStoreInjectable from "../workloads-pods/store.injectable";
import replicaSetStoreInjectable from "../workloads-replicasets/store.injectable";
import { StatefulSetDetails } from "../workloads-statefulsets/statefulset-details";

import type { KubeObject } from "@freelensapp/kube-object";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { SubscribeStores } from "../../kube-watch-api/kube-watch-api";
import type { DiRender } from "../test-utils/renderFor";
import type { PodStore } from "../workloads-pods/store";

const allNamespaces = ["alpha", "beta", "zeta"];
const template = { metadata: { labels: { app: "web" } }, spec: { containers: [{ name: "web", image: "nginx" }] } };
const spec = { replicas: 1, selector: { matchLabels: { app: "web" } }, strategy: { type: "Recreate" }, template };

const objectIn = <T,>(
  KubeObjectClass: new (data: never) => T,
  namespace: string,
  { apiVersion = "apps/v1", kind, owner, ...rest }: { apiVersion?: string; kind: string; owner?: string; spec: object },
) => {
  const name = `${kind.toLowerCase()}-in-${namespace}`;

  return new KubeObjectClass({
    apiVersion,
    kind,
    metadata: {
      name,
      namespace,
      resourceVersion: "1",
      uid: name,
      labels: { app: "web" },
      selfLink: `/apis/${apiVersion}/namespaces/${namespace}/${kind.toLowerCase()}s/${name}`,
      ...(owner && { ownerReferences: [{ apiVersion, kind: owner, name: owner, uid: `${owner}-in-${namespace}` }] }),
    },
    ...rest,
  } as never);
};
const podIn = (namespace: string) =>
  objectIn(Pod, namespace, { apiVersion: "v1", kind: "Pod", owner: "statefulset", spec: { containers: [] } });
const statefulSetIn = (namespace: string) => objectIn(StatefulSet, namespace, { kind: "StatefulSet", spec });

describe("the children in the details of an object of a user without rights in the whole cluster", () => {
  let render: DiRender;
  let subscribeStores: SubscribeStores;
  let podStore: PodStore;
  let failing: Set<string>;

  const fakeLists = (store: KubeObjectStore<any, any, any>, createIn: (namespace: string) => KubeObject) => {
    const versions = new Map<string, string>();

    vi.spyOn(store.api, "getResourceVersion").mockImplementation((namespace = "") => versions.get(namespace as string));
    vi.spyOn(store.api, "watch").mockReturnValue(noop);
    vi.spyOn(store.api, "list").mockImplementation((async ({ namespace }: { namespace: string }) => {
      if (failing.has(namespace)) {
        throw new Error("timed out");
      }

      versions.set(namespace, "1");

      return [createIn(namespace)];
    }) as never);
  };

  const mount = async (details: React.ReactElement) => {
    const result = render(details);

    await act(async () => {});

    return result;
  };

  beforeEach(() => {
    const di = getDiForUnitTesting();
    const clusterContext = {
      allNamespaces,
      contextNamespaces: allNamespaces,
      hasSelectedAll: false,
      isLoadingAll: () => false,
      isGlobalWatchEnabled: () => false,
      isGlobalListEnabled: () => false,
      namespaceWatchBudget: createNamespaceWatchBudget(),
    };
    const logger = { debug: noop, error: noop, info: noop, silly: noop, warn: noop };

    failing = new Set();
    vi.spyOn(console, "warn").mockImplementation(noop);
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(
      hostedClusterInjectable,
      () => new Cluster({ contextName: "some-context-name", id: "some-cluster-id", kubeConfigPath: "/some-path" }),
    );
    di.override(clusterFrameContextForNamespacedResourcesInjectable, () => clusterContext);
    ({ subscribeStores } = new KubeWatchApi({ clusterContext, logger }));
    di.override(subscribeStoresInjectable, () => subscribeStores);

    podStore = di.inject(podStoreInjectable);
    podStore.loadKubeMetrics = async () => {};
    fakeLists(podStore, podIn);
    fakeLists(di.inject(replicaSetStoreInjectable), (namespace) =>
      objectIn(ReplicaSet, namespace, { kind: "ReplicaSet", owner: "deployment", spec }),
    );

    render = renderFor(di);
  });

  it("stay those that the Pods list had when their own list fails, there and in the details", async () => {
    subscribeStores([podStore], { onLoadFailure: noop })();
    await act(async () => {});
    failing.add("beta");
    const { container } = await mount(<StatefulSetDetails object={statefulSetIn("beta")} />);

    expect(container).toHaveTextContent("pod-in-beta");
    expect(podStore.items.map((pod) => pod.getNs())).toEqual(allNamespaces);
  });

  it.each([
    ["as the first details", false],
    ["after those of an object in another namespace", true],
  ])("are not shown as missing when their list fails, %s", async (_, isOtherLoaded) => {
    if (isOtherLoaded) {
      (await mount(<StatefulSetDetails object={statefulSetIn("alpha")} />)).unmount();
    }

    failing.add("beta");
    const { container } = await mount(<StatefulSetDetails object={statefulSetIn("beta")} />);

    expect(container.querySelector(".PodDetailsList .Spinner")).toBeInTheDocument();
  });

  it("are not shown as missing for a Deployment whose ReplicaSets have not been listed", async () => {
    const deploymentIn = (namespace: string) => objectIn(Deployment, namespace, { kind: "Deployment", spec });

    (await mount(<DeploymentDetails object={deploymentIn("alpha")} />)).unmount();
    failing.add("beta");
    const { container } = await mount(<DeploymentDetails object={deploymentIn("beta")} />);

    expect(container.querySelector(".ReplicaSets .Spinner")).toBeInTheDocument();
  });
});
