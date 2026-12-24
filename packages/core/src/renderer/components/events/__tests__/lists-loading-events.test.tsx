/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeEach, describe, expect, it } from "vitest";
import appPathsStateInjectable from "../../../../common/app-paths/app-paths-state.injectable";
import directoryForKubeConfigsInjectable from "../../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../../common/cluster/cluster";
import requestAllNodeMetricsInjectable from "../../../../common/k8s-api/endpoints/metrics.api/request-metrics-for-all-nodes.injectable";
import hostedClusterInjectable from "../../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import subscribeStoresInjectable from "../../../kube-watch-api/subscribe-stores.injectable";
import currentlyInClusterFrameInjectable from "../../../routes/currently-in-cluster-frame.injectable";
import storesAndApisCanBeCreatedInjectable from "../../../stores-apis-can-be-created.injectable";
import { NodesRoute } from "../../nodes/route";
import nodeStoreInjectable from "../../nodes/store.injectable";
import { renderFor } from "../../test-utils/renderFor";
import { CronJobs } from "../../workloads-cronjobs/cronjobs";
import { DaemonSets } from "../../workloads-daemonsets/daemonsets";
import { Deployments } from "../../workloads-deployments/deployments";
import { Jobs } from "../../workloads-jobs/jobs";
import loadPodsFromAllNamespacesInjectable from "../../workloads-pods/load-pods-from-all-namespaces.injectable";
import { Pods } from "../../workloads-pods/pods";
import podStoreInjectable from "../../workloads-pods/store.injectable";
import { ReplicaSets } from "../../workloads-replicasets/replicasets";
import { StatefulSets } from "../../workloads-statefulsets/statefulsets";

import type { SubscribeStores } from "../../../kube-watch-api/kube-watch-api";
import type { DiRender } from "../../test-utils/renderFor";

// A subscription of the event store lists every event of the selected namespaces and watches them.
describe("lists that load the events", () => {
  let render: DiRender;
  let subscribedKinds: string[];

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(appPathsStateInjectable, () => ({ get: () => ({}) }));
    di.override(currentlyInClusterFrameInjectable, () => true);
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path-to-a-kubeconfig",
        }),
    );
    di.override(loadPodsFromAllNamespacesInjectable, () => () => {});
    di.override(requestAllNodeMetricsInjectable, () => async () => ({}) as never);

    subscribedKinds = [];
    di.override(
      subscribeStoresInjectable,
      (): SubscribeStores => (stores) => {
        subscribedKinds.push(...stores.map((store) => store.api.kind));

        return () => {};
      },
    );

    di.inject(nodeStoreInjectable).loadKubeMetrics = async () => {};
    di.inject(podStoreInjectable).loadKubeMetrics = async () => {};

    render = renderFor(di);
  });

  it.each([
    { kind: "Deployment", Page: Deployments },
    { kind: "StatefulSet", Page: StatefulSets },
    { kind: "DaemonSet", Page: DaemonSets },
    { kind: "ReplicaSet", Page: ReplicaSets },
    { kind: "Job", Page: Jobs },
    { kind: "CronJob", Page: CronJobs },
    { kind: "Node", Page: NodesRoute },
  ])("the list of $kind objects does not, as it shows nothing from them", ({ kind, Page }) => {
    render(<Page />);

    expect(subscribedKinds).toContain(kind);
    expect(subscribedKinds).not.toContain("Event");
  });

  it("the list of Pod objects does, for its warning column", () => {
    render(<Pods />);

    expect(subscribedKinds).toEqual(["Pod", "Event"]);
  });
});
