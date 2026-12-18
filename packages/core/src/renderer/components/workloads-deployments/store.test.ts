/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Deployment, Pod, PodStatusPhase } from "@freelensapp/kube-object";
import { observable } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import directoryForKubeConfigsInjectable from "../../../common/app-paths/directory-for-kube-configs/directory-for-kube-configs.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import { Cluster } from "../../../common/cluster/cluster";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import podStoreInjectable from "../workloads-pods/store.injectable";
import deploymentStoreInjectable from "./store.injectable";

import type { PodStore } from "../workloads-pods/store";
import type { DeploymentStore } from "./store";

const makeDeployment = (name: string, namespace: string, labels: Record<string, string> | undefined) =>
  new Deployment({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name,
      namespace,
      resourceVersion: "1",
      uid: `${namespace}-${name}`,
      selfLink: `/apis/apps/v1/namespaces/${namespace}/deployments/${name}`,
    },
    spec: {
      replicas: 1,
      selector: { matchLabels: {} },
      strategy: { type: "RollingUpdate" },
      template: { metadata: { labels }, spec: { containers: [] } },
    },
  } as unknown as ConstructorParameters<typeof Deployment>[0]);

const makePod = (name: string, namespace: string, labels: Record<string, string> | undefined, phase: string) =>
  new Pod({
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name,
      namespace,
      labels,
      resourceVersion: "1",
      uid: `${namespace}-${name}`,
      selfLink: `/api/v1/namespaces/${namespace}/pods/${name}`,
    },
    status: {
      phase,
      conditions: ["Initialized", "Ready"].map((type) => ({
        type,
        status: phase === "Running" ? "True" : "False",
        lastProbeTime: 1,
        lastTransitionTime: "1",
      })),
    },
  } as unknown as ConstructorParameters<typeof Pod>[0]);

describe("DeploymentStore child pods", () => {
  let podStore: PodStore;
  let deploymentStore: DeploymentStore;

  // The statuses the way they were computed before getStatuses indexed the
  // pods by namespace: every pod tested through getChildPods.
  const referenceStatuses = (deployments: Deployment[]) => {
    const status = { running: 0, failed: 0, pending: 0 };

    for (const deployment of deployments) {
      const statuses = new Set(deploymentStore.getChildPods(deployment).map((pod) => pod.getStatus()));

      if (statuses.has(PodStatusPhase.FAILED)) {
        status.failed++;
      } else if (statuses.has(PodStatusPhase.PENDING)) {
        status.pending++;
      } else {
        status.running++;
      }
    }

    return status;
  };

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
          kubeConfigPath: "/some-path-to-a-kubeconfig",
        }),
    );

    podStore = di.inject(podStoreInjectable);
    deploymentStore = di.inject(deploymentStoreInjectable);
  });

  const pods = [
    makePod("a1", "one", { app: "a", tier: "web" }, "Running"),
    makePod("a2", "two", { app: "a", tier: "web" }, "Failed"),
    makePod("b1", "one", { app: "b" }, "Pending"),
    makePod("a3", "one", { app: "a", tier: "web", extra: "x" }, "Running"),
    makePod("a4", "one", { app: "a" }, "Failed"),
    makePod("bare", "one", undefined, "Running"),
    makePod("a5", "one", { app: "a", tier: "web" }, "Running"),
  ];

  it("returns the pods of the namespace that carry all template labels, in store order", () => {
    podStore.items = observable.array(pods);

    const deployment = makeDeployment("a", "one", { app: "a", tier: "web" });

    expect(deploymentStore.getChildPods(deployment).map((pod) => pod.getName())).toEqual(["a1", "a3", "a5"]);
  });

  it("reads none of the pods of the other namespaces", () => {
    podStore.items = observable.array(pods);

    const deployment = makeDeployment("a", "two", { app: "a", tier: "web" });

    // The pod store's index is built once per change of the pods, not per call.
    deploymentStore.getChildPods(deployment);

    const otherNamespaces = pods.filter((pod) => pod.getNs() !== "two");
    const spies = otherNamespaces.flatMap((pod) => [vi.spyOn(pod, "getNs"), vi.spyOn(pod, "getLabels")]);
    const itemsRead = vi.spyOn(podStore, "items", "get");

    expect(deploymentStore.getChildPods(deployment).map((pod) => pod.getName())).toEqual(["a2"]);
    expect(deploymentStore.getChildPods(makeDeployment("a", "three", { app: "a" }))).toEqual([]);

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }

    expect(itemsRead).not.toHaveBeenCalled();
  });

  it("gives the statuses getChildPods implies, including empty labels and unknown namespaces", () => {
    podStore.items = observable.array(pods);

    const deployments = [
      makeDeployment("web", "one", { app: "a", tier: "web" }), // running pods only
      makeDeployment("web", "two", { app: "a", tier: "web" }), // failed pod from the other namespace
      makeDeployment("pending", "one", { app: "b" }), // pending
      makeDeployment("failed", "one", { app: "a" }), // failed wins over running
      makeDeployment("anything", "one", {}), // empty labels match every pod of the namespace
      makeDeployment("nolabels", "one", undefined),
      makeDeployment("nothing", "one", { app: "zzz" }), // no pods counts as running
      makeDeployment("elsewhere", "three", { app: "a" }), // namespace without pods
    ];

    expect(deploymentStore.getStatuses(deployments)).toEqual(referenceStatuses(deployments));
    expect(deploymentStore.getStatuses(deployments)).toEqual({ running: 3, failed: 4, pending: 1 });
  });

  it("returns zero counts for no deployments", () => {
    podStore.items = observable.array(pods);

    expect(deploymentStore.getStatuses([])).toEqual({ running: 0, failed: 0, pending: 0 });
    expect(deploymentStore.getStatuses(undefined)).toEqual({ running: 0, failed: 0, pending: 0 });
  });

  it("counts a label value that only differs by the separator as a different label", () => {
    podStore.items = observable.array([makePod("p", "one", { "a=b": "c" }, "Failed")]);

    const deployments = [makeDeployment("d", "one", { a: "b=c" })];

    expect(deploymentStore.getStatuses(deployments)).toEqual(referenceStatuses(deployments));
  });

  // The implementations before the label index, kept to compare against.
  const oldGetChildPods = (deployment: Deployment) =>
    podStore.getByLabel(deployment.getTemplateLabels()).filter((pod) => pod.getNs() === deployment.getNs());

  const oldGetStatuses = (deployments: Deployment[]) => {
    const status = { running: 0, failed: 0, pending: 0 };
    const podsByNamespace = new Map<string, Pod[]>();

    for (const pod of podStore.items) {
      podsByNamespace.set(pod.getNs(), [...(podsByNamespace.get(pod.getNs()) ?? []), pod]);
    }

    for (const deployment of deployments) {
      const templateLabels = deployment.getTemplateLabels();
      const childPods = (podsByNamespace.get(deployment.getNs()) ?? []).filter((pod) => {
        const podLabels = pod.getLabels();

        return templateLabels.every((label) => podLabels.includes(label));
      });
      const statuses = new Set(childPods.map((pod) => pod.getStatus()));

      if (statuses.has(PodStatusPhase.FAILED)) {
        status.failed++;
      } else if (statuses.has(PodStatusPhase.PENDING)) {
        status.pending++;
      } else {
        status.running++;
      }
    }

    return status;
  };

  it("gives the same statuses and child pods as the unindexed implementation on generated data", () => {
    let seed = 12345;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;

      return seed % n;
    };
    const keys = ["app", "tier", "a=b", "a", "env", "x"];
    const values = ["web", "db", "b=c", "c", "prod", ""];
    const phases = ["Running", "Pending", "Failed", "Succeeded", "Unknown"];
    const namespaces = ["n0", "n1", "n2", "n3"];
    const randomLabels = (max: number) => {
      const labels: Record<string, string> = {};

      for (let i = random(max + 1); i > 0; i--) {
        labels[keys[random(keys.length)]] = values[random(values.length)];
      }

      return random(10) === 0 ? undefined : labels;
    };

    for (let round = 0; round < 20; round++) {
      podStore.items = observable.array(
        Array.from({ length: 150 }, (_, i) =>
          makePod(`p${round}-${i}`, namespaces[random(3)], randomLabels(4), phases[random(phases.length)]),
        ),
      );

      const deployments = Array.from({ length: 40 }, (_, i) =>
        makeDeployment(`d${i}`, namespaces[random(namespaces.length)], randomLabels(3)),
      );

      expect(deploymentStore.getStatuses(deployments)).toEqual(oldGetStatuses(deployments));

      for (const deployment of deployments) {
        const next = deploymentStore.getChildPods(deployment);

        expect(next).toEqual(oldGetChildPods(deployment));
        expect(next.map((pod) => pod.getId())).toEqual(oldGetChildPods(deployment).map((pod) => pod.getId()));
        expect(deploymentStore.getStatuses([deployment])).toEqual(oldGetStatuses([deployment]));
      }
    }
  });

  it("follows pods that come and go between calls the way a fresh computation does", () => {
    let seed = 777;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;

      return seed % n;
    };
    const labelSets: (Record<string, string> | undefined)[] = [
      { app: "a" },
      { app: "a", tier: "web" },
      { app: "b" },
      { "a=b": "c" },
      {},
      undefined,
    ];
    const phases = ["Running", "Pending", "Failed", "Succeeded"];
    const deployments = [
      makeDeployment("d1", "n0", { app: "a" }),
      makeDeployment("d2", "n0", { app: "a", tier: "web" }),
      makeDeployment("d3", "n1", { app: "b" }),
      makeDeployment("d4", "n1", {}),
      makeDeployment("d5", "n2", { "a=b": "c" }),
      makeDeployment("d6", "n9", { app: "a" }),
    ];
    let counter = 0;
    let current: Pod[] = [];

    for (let round = 0; round < 60; round++) {
      // A watch flush: some pods deleted, some replaced by a new object, some added.
      current = current.filter(() => random(4) !== 0);
      current = current.map((pod) =>
        random(5) === 0
          ? makePod(pod.getName(), pod.getNs(), labelSets[random(labelSets.length)], phases[random(phases.length)])
          : pod,
      );

      for (let i = random(12); i > 0; i--) {
        current.push(
          makePod(`p${counter++}`, `n${random(3)}`, labelSets[random(labelSets.length)], phases[random(phases.length)]),
        );
      }

      podStore.items = observable.array(current);

      expect(deploymentStore.getStatuses(deployments)).toEqual(oldGetStatuses(deployments));
      // a second call with nothing changed takes the unchanged path
      expect(deploymentStore.getStatuses(deployments)).toEqual(oldGetStatuses(deployments));

      for (const deployment of deployments) {
        expect(deploymentStore.getStatuses([deployment])).toEqual(oldGetStatuses([deployment]));
      }
    }

    podStore.items = observable.array([]);

    expect(deploymentStore.getStatuses(deployments)).toEqual(oldGetStatuses(deployments));
  });
});
