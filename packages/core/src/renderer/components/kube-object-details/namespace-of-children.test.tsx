/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  DaemonSet,
  Deployment,
  Job,
  Namespace,
  PersistentVolumeClaim,
  ReplicaSet,
  Service,
  StatefulSet,
} from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { beforeEach, describe, expect, it } from "vitest";
import { Cluster } from "../../../common/cluster/cluster";
import hostedClusterInjectable from "../../cluster-frame-context/hosted-cluster.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import portForwardStoreInjectable from "../../port-forward/port-forward-store/port-forward-store.injectable";
import storesAndApisCanBeCreatedInjectable from "../../stores-apis-can-be-created.injectable";
import { NamespaceDetails } from "../namespaces/namespace-details";
import { ServiceDetails } from "../network-services/service-details";
import { PersistentVolumeClaimDetails } from "../storage-volume-claims/volume-claim-details";
import { renderFor } from "../test-utils/renderFor";
import { DaemonSetDetails } from "../workloads-daemonsets/daemonset-details";
import { DeploymentDetails } from "../workloads-deployments/deployment-details";
import { JobDetails } from "../workloads-jobs/job-details";
import { ReplicaSetDetails } from "../workloads-replicasets/replicaset-details";
import { StatefulSetDetails } from "../workloads-statefulsets/statefulset-details";

import type { PortForwardStore } from "../../port-forward";
import type { DiRender } from "../test-utils/renderFor";

const template = {
  metadata: { labels: { app: "web" } },
  spec: { containers: [{ name: "web", image: "nginx" }] },
};
const workloadSpec = {
  replicas: 1,
  selector: { matchLabels: { app: "web" } },
  strategy: { type: "Recreate" },
  updateStrategy: { type: "RollingUpdate" },
  template,
};

const createObject = <T,>(
  KubeObjectClass: new (data: never) => T,
  { apiVersion, kind, spec }: { apiVersion: string; kind: string; spec: object },
) =>
  new KubeObjectClass({
    apiVersion,
    kind,
    metadata: {
      name: "web",
      namespace: "some-namespace",
      resourceVersion: "1",
      uid: "web-uid",
      selfLink: `/apis/${apiVersion}/namespaces/some-namespace/${kind.toLowerCase()}s/web`,
    },
    spec,
  } as never);

const cases = {
  DaemonSet: {
    details: (
      <DaemonSetDetails
        object={createObject(DaemonSet, { apiVersion: "apps/v1", kind: "DaemonSet", spec: workloadSpec })}
      />
    ),
    children: ["Pod"],
  },
  Deployment: {
    details: (
      <DeploymentDetails
        object={createObject(Deployment, { apiVersion: "apps/v1", kind: "Deployment", spec: workloadSpec })}
      />
    ),
    children: ["ReplicaSet", "Pod"],
  },
  Job: {
    details: <JobDetails object={createObject(Job, { apiVersion: "batch/v1", kind: "Job", spec: { template } })} />,
    children: ["Pod"],
  },
  PersistentVolumeClaim: {
    details: (
      <PersistentVolumeClaimDetails
        object={createObject(PersistentVolumeClaim, {
          apiVersion: "v1",
          kind: "PersistentVolumeClaim",
          spec: {
            accessModes: ["ReadWriteOnce"],
            storageClassName: "fast",
            resources: { requests: { storage: "1Gi" } },
          },
        })}
      />
    ),
    children: ["Pod"],
  },
  ReplicaSet: {
    details: (
      <ReplicaSetDetails
        object={createObject(ReplicaSet, { apiVersion: "apps/v1", kind: "ReplicaSet", spec: workloadSpec })}
      />
    ),
    children: ["Pod"],
  },
  Service: {
    details: (
      <ServiceDetails
        object={createObject(Service, { apiVersion: "v1", kind: "Service", spec: { type: "ClusterIP", ports: [] } })}
      />
    ),
    children: ["EndpointSlice"],
  },
  StatefulSet: {
    details: (
      <StatefulSetDetails
        object={createObject(StatefulSet, { apiVersion: "apps/v1", kind: "StatefulSet", spec: workloadSpec })}
      />
    ),
    children: ["Pod"],
  },
};

describe("the children that the details of an object load", () => {
  let render: DiRender;
  let subscriptions: { kinds: string[]; namespaces?: string[] }[];

  beforeEach(() => {
    const di = getDiForUnitTesting();

    subscriptions = [];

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
    di.override(portForwardStoreInjectable, () => ({ watch: () => noop }) as unknown as PortForwardStore);
    di.override(subscribeStoresInjectable, () => (stores, { namespaces } = {}) => {
      subscriptions.push({ kinds: stores.map((store) => store.api.kind), namespaces });

      return noop;
    });

    render = renderFor(di);
  });

  it.each(Object.entries(cases))("are those of the namespace of the %s", (_kind, { details, children }) => {
    render(details);

    expect(subscriptions).toEqual([{ kinds: children, namespaces: ["some-namespace"] }]);
  });

  it("are those in the Namespace itself", () => {
    const namespace = new Namespace({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        name: "some-namespace",
        resourceVersion: "1",
        uid: "some-namespace-uid",
        selfLink: "/api/v1/namespaces/some-namespace",
      },
    });

    render(<NamespaceDetails object={namespace} />);

    expect(subscriptions).toEqual([{ kinds: ["ResourceQuota", "LimitRange"], namespaces: ["some-namespace"] }]);
  });
});
