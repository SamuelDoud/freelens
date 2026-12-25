/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { CronJob, Job } from "@freelensapp/kube-object";
import { computed, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import appPathsStateInjectable from "../../../common/app-paths/app-paths-state.injectable";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import isTableColumnHiddenInjectable from "../../../features/user-preferences/common/is-table-column-hidden.injectable";
import { advanceFakeTime, testUsingFakeTime } from "../../../test-utils/use-fake-time";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import watchReconnectInjectable from "../../k8s/watch-reconnect/watch-reconnect.injectable";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import siblingTabsInjectable from "../../routes/sibling-tabs.injectable";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import kubeSelectedUrlParamInjectable from "../kube-detail-params/kube-selected-url.injectable";
import toggleKubeDetailsPaneInjectable from "../kube-detail-params/toggle-details.injectable";
import { renderFor } from "../test-utils/renderFor";
import { CronJobs } from "../workloads-cronjobs/cronjobs";
import cronJobStoreInjectable from "../workloads-cronjobs/store.injectable";
import { Jobs } from "./jobs";
import jobStoreInjectable from "./store.injectable";

import type { CronJobStatus, JobStatus } from "@freelensapp/kube-object";

import type { DiContainer } from "@ogre-tools/injectable";

const metadata = (name: string, plural: string) => ({
  name,
  namespace: "default",
  uid: name,
  resourceVersion: "1",
  creationTimestamp: "2015-10-21T07:00:00Z",
  selfLink: `/apis/batch/v1/namespaces/default/${plural}/${name}`,
});

const makeJob = (name: string, status: JobStatus) =>
  new Job({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: metadata(name, "jobs"),
    spec: { template: { spec: {} } } as Job["spec"],
    status,
  });

const makeCronJob = (name: string, status: CronJobStatus) =>
  new CronJob({
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: metadata(name, "cronjobs"),
    spec: { schedule: "* * * * *" } as CronJob["spec"],
    status,
  });

// A row renders only when its own object changes, so a text that depends on the time has to update itself.
describe("times in the lists of jobs and cron jobs", () => {
  let di: DiContainer;

  beforeEach(() => {
    testUsingFakeTime("2015-10-21T07:28:00Z");
    di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(isTableColumnHiddenInjectable, () => () => false);
    di.override(subscribeStoresInjectable, () => () => () => {});
    di.override(siblingTabsInjectable, () => computed(() => []));
    di.override(kubeSelectedUrlParamInjectable, () => ({ get: () => "" }));
    di.override(toggleKubeDetailsPaneInjectable, () => null);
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
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const cells = (container: Element, column: string) =>
    [...container.querySelectorAll(`.VirtualList .TableCell.${column} .badge`)].map((cell) => cell.textContent);

  it("counts the duration of a running job, and keeps that of a finished one", () => {
    const store = di.inject(jobStoreInjectable);

    runInAction(() => {
      store.items.replace([
        makeJob("finished", { startTime: "2015-10-21T07:00:00Z", completionTime: "2015-10-21T07:00:30Z" }),
        makeJob("pending", {}),
        makeJob("running", { startTime: "2015-10-21T07:27:50Z" }),
      ]);
      store.isLoaded = true;
    });

    const { container } = renderFor(di)(<Jobs />);

    expect(cells(container, "duration")).toEqual(["30s", "0s", "10s"]);

    advanceFakeTime(5000);

    expect(cells(container, "duration")).toEqual(["30s", "0s", "15s"]);
  });

  it("counts the time since the last schedule of a cron job", () => {
    const store = di.inject(cronJobStoreInjectable);

    runInAction(() => {
      store.items.replace([
        makeCronJob("new", {}),
        makeCronJob("scheduled", { lastScheduleTime: "2015-10-21T07:27:50Z" }),
      ]);
      store.isLoaded = true;
    });

    const { container } = renderFor(di)(<CronJobs />);

    expect(cells(container, "last-schedule")).toEqual(["-", "10s"]);

    advanceFakeTime(5000);

    expect(cells(container, "last-schedule")).toEqual(["-", "15s"]);
  });
});
