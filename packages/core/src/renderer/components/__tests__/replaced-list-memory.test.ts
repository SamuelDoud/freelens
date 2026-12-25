/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { CronJob, Deployment, Job, Pod } from "@freelensapp/kube-object";
import { beforeEach, describe, expect, it } from "vitest";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import { releaseFromItemCount } from "../../../common/k8s-api/kube-object.store";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import deploymentStoreInjectable from "../workloads-deployments/store.injectable";
import jobStoreInjectable from "../workloads-jobs/store.injectable";
import podStoreInjectable from "../workloads-pods/store.injectable";

import type { DiContainer } from "@ogre-tools/injectable";

import type { DeploymentStore } from "../workloads-deployments/store";
import type { PodStore } from "../workloads-pods/store";

// Opening another view of the same objects lists them again, which replaces
// every object of the store. The new view may not make the lookups the previous
// view made, so the index of a lookup must not be what keeps the previous list
// in memory.

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const collectGarbage = async () => {
  for (let pass = 0; pass < 3; pass++) {
    await setImmediate();
    gc();
  }
};

const metadata = (kind: string, uid: string, name = "some-name") => ({
  name,
  namespace: "some-namespace",
  resourceVersion: "1",
  uid,
  selfLink: `/some-api/${kind}/${name}`,
  ownerReferences: [
    { apiVersion: "batch/v1", kind: "CronJob", name: "some-owner", uid: "some-owner-uid", controller: true },
  ],
});

const createPod = (uid: string, name?: string) =>
  new Pod({
    apiVersion: "v1",
    kind: "Pod",
    metadata: metadata("pods", uid, name),
    spec: { containers: [], nodeName: "some-node" },
  } as never);

const createJob = (uid: string) =>
  new Job({ apiVersion: "batch/v1", kind: "Job", metadata: metadata("jobs", uid) } as never);

const deployment = new Deployment({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: metadata("deployments", "some-deployment-uid"),
  spec: { template: { metadata: {} } },
} as never);

const cronJob = new CronJob({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { ...metadata("cronjobs", "some-owner-uid"), name: "some-owner" },
} as never);

describe("the objects of a list that another list has replaced", () => {
  let di: DiContainer;

  beforeEach(() => {
    di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path",
          accessibleNamespaces: ["some-namespace"],
        }),
    );
  });

  const replacePods = (uid: string) => {
    const store = di.inject(podStoreInjectable);

    store.items.replace([createPod(uid)]);

    return store;
  };

  const replaceJobs = (uid: string) => {
    const store = di.inject(jobStoreInjectable);

    store.items.replace([createJob(uid)]);

    return store;
  };

  const lookups = [
    {
      lookup: "a pod by path",
      replace: replacePods,
      find: () => [di.inject(podStoreInjectable).getByPath("/some-api/pods/some-name")],
    },
    {
      lookup: "the pods of an owner",
      replace: replacePods,
      find: () => di.inject(podStoreInjectable).getPodsByOwnerId("some-owner-uid"),
    },
    {
      lookup: "the jobs of a cron job",
      replace: replaceJobs,
      find: () => di.inject(jobStoreInjectable).getJobsByOwner(cronJob),
    },
  ];

  it.each(lookups)("are not kept in memory by a lookup of $lookup", async ({ replace, find }) => {
    const replaceAndFind = (uid: string) => {
      const store = replace(uid);

      expect(find()).toEqual([store.items[0]]);

      return new WeakRef(store.items[0]);
    };
    const old = replaceAndFind("old");

    replace("new");
    await collectGarbage();

    expect(old.deref()?.getId()).toBeUndefined();
  });
});

describe("the pods of a store that has been listed, read and watched", () => {
  const podCount = releaseFromItemCount;
  let store: PodStore;
  let deploymentStore: DeploymentStore;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    di.override(directoryForUserDataInjectable, () => "/some-user-store-path");
    di.override(directoryForKubeConfigsInjectable, () => "/some-kube-configs");
    di.override(storesAndApisCanBeCreatedInjectable, () => true);
    di.override(
      hostedClusterInjectable,
      () =>
        new Cluster({
          contextName: "some-context-name",
          id: "some-cluster-id",
          kubeConfigPath: "/some-path",
          accessibleNamespaces: ["some-namespace"],
        }),
    );

    let generation = 0;

    store = di.inject(podStoreInjectable);
    deploymentStore = di.inject(deploymentStoreInjectable);
    // Not a mock, which would hold every list it has returned
    store.api.list = async ({ onPage } = {}) => {
      generation += 1;

      const pods = Array.from({ length: podCount }, (_, index) => createPod(`${generation}-${index}`, `pod-${index}`));
      const page = pods.length / 2;

      onPage?.({
        items: pods.slice(0, page),
        loaded: page,
        remainingItemCount: page,
        resourceVersion: "1",
        done: false,
      });
      onPage?.({ items: pods.slice(page), loaded: podCount, remainingItemCount: 0, resourceVersion: "1", done: true });

      return pods;
    };
  });

  // Every lookup the views make, and a flush of the watch, so that the store keeps all that it can
  const loadAndRead = async () => {
    await store.loadAll();

    for (let time = 0; time < 2; time++) {
      expect(store.getById(store.items[1].getId())).toBe(store.items[1]);
      expect(store.getByPath(store.items[1].selfLink)).toBe(store.items[1]);
    }

    expect(store.getPodsByNode("some-node")).toHaveLength(podCount);
    expect(store.getTotalCount()).toBe(podCount);
    expect(deploymentStore.getStatuses([deployment])).toEqual({ running: 0, failed: 0, pending: 1 });

    const [{ metadata: changed }] = store.items;
    const { eventsBuffer, updateFromEventsBuffer } = store as unknown as {
      eventsBuffer: unknown[];
      updateFromEventsBuffer: () => void;
    };

    eventsBuffer.push({
      type: "MODIFIED",
      object: {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { ...changed, resourceVersion: "2" },
        spec: { containers: [] },
      },
    });
    updateFromEventsBuffer();
    expect(store.items[0].getResourceVersion()).toBe("2");

    return store.items.map((pod) => new WeakRef(pod));
  };
  const countHeld = async (pods: WeakRef<Pod>[]) => {
    await collectGarbage();

    return pods.filter((pod) => pod.deref()).length;
  };

  it("are held while the store has them", async () => {
    expect(await countHeld(await loadAndRead())).toBe(podCount);
  });

  it("are freed when the store is released", async () => {
    const pods = await loadAndRead();

    store.release();

    expect(await countHeld(pods)).toBe(0);
  });

  it("are freed when the store is reset", async () => {
    const pods = await loadAndRead();

    store.reset();

    expect(await countHeld(pods)).toBe(0);
  });

  it("are freed when they are listed again", async () => {
    const pods = await loadAndRead();

    await store.loadAll();

    expect(store.items).toHaveLength(podCount);
    expect(await countHeld(pods)).toBe(0);
  });
});
