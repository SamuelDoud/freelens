/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import { apiBaseServerAddressInjectionToken } from "../../../common/k8s-api/api-base-configs";
import apiManagerInjectable from "../../../common/k8s-api/api-manager/manager.injectable";
import createKubeJsonApiInjectable from "../../../common/k8s-api/create-kube-json-api.injectable";
import { isFullyLoaded } from "../../../common/k8s-api/is-fully-loaded";
import { apiKubePrefix } from "../../../common/vars";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import ingressClassStoreInjectable from "../../../renderer/components/network-ingresses/ingress-class-store.injectable";
import serviceStoreInjectable from "../../../renderer/components/network-services/store.injectable";
import nodeStoreInjectable from "../../../renderer/components/nodes/store.injectable";
import podStoreInjectable from "../../../renderer/components/workloads-pods/store.injectable";
import { getClusterCloudStatusChannel } from "../../cloud/common/state";
import { routeKinds } from "../../traffic-map/common/gateway-api";

import type { KubeObject } from "@freelensapp/kube-object";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { CloudId } from "../../cloud/common/clouds";
import type { LbContext } from "../common/context";
import type { K8sObject } from "../common/objects";

type AnyStore = KubeObjectStore<KubeObject, any, any>;

/** The cluster around a load balancer, as the cluster frame knows it, and how to read more of it. */
export interface LoadBalancerEnvironment {
  readonly clusterId: string | undefined;
  /** Whether the cluster serves a kind of a group (any kind of it when `kind` is undefined). */
  served(group: string, kind?: string): boolean;
  /** What the stores hold now: reading it in a reaction observes them. */
  context(extra?: Partial<LbContext>): LbContext;
  /**
   * The custom resources the stores hold (MetalLB, the AWS Load Balancer Controller, Gateway API
   * routes). Looking a store up can create it, so this is never called while rendering.
   */
  storedLists(): Partial<LbContext>;
  /** The version of a kind the cluster serves, to read it; undefined when it does not serve it. */
  versionOf(group: string, kind: string): string | undefined;
  /** The cloud whose credentials are tied to the cluster; asked of the main process, kept a minute. */
  cloud(): Promise<CloudId | undefined>;
  get(path: string, query?: Record<string, string | number>): Promise<unknown>;
}

const k8s = (objects: readonly KubeObject[]) => objects as unknown as readonly K8sObject[];

const loaded = (store: AnyStore | undefined) =>
  store && isFullyLoaded(store) && !store.failedLoading ? k8s(store.items) : undefined;

const cloudTtlMs = 60_000;

const loadBalancerEnvironmentInjectable = getInjectable({
  id: "load-balancer-environment",
  instantiate: (di): LoadBalancerEnvironment => {
    const hostedCluster = di.inject(hostedClusterInjectable);
    const clusterId = di.inject(hostedClusterIdInjectable);
    const apiManager = di.inject(apiManagerInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const services = di.inject(serviceStoreInjectable) as unknown as AnyStore;
    const nodes = di.inject(nodeStoreInjectable) as unknown as AnyStore;
    const pods = di.inject(podStoreInjectable) as unknown as AnyStore;
    const ingressClasses = di.inject(ingressClassStoreInjectable) as unknown as AnyStore;
    const namespaces = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    // Without the frame's notification of a 403: a list the user may not read leaves a part out.
    const api = di.inject(createKubeJsonApiInjectable)({
      serverAddress: di.inject(apiBaseServerAddressInjectionToken),
      apiBase: apiKubePrefix,
    });
    let cloud: { value: CloudId | undefined; at: number } | undefined;

    const known = () => hostedCluster?.knownResources ?? [];
    const served = (group: string, kind?: string) =>
      known().some((resource) => resource.group === group && (!kind || resource.kind === kind));
    const storeOf = (group: string, kind: string) => {
      const api = apiManager.getApi((each) => each.kind === kind && each.apiVersionWithGroup.startsWith(`${group}/`));

      return api ? (apiManager.getStore(api) as AnyStore | undefined) : undefined;
    };

    return {
      clusterId,
      served,
      context: (extra = {}) => {
        const podsLoaded = isFullyLoaded(pods) && !pods.failedLoading;
        // A store holds the namespaces the window shows: only with every one of them is a Service
        // missing from it missing from the cluster.
        const all = namespaces.hasSelectedAll;
        const shown = (namespace: string | undefined) => all || namespaces.contextNamespaces.includes(namespace ?? "");

        return {
          now: Date.now(),
          served,
          ...(all && loaded(services) ? { services: loaded(services) } : {}),
          ...(loaded(nodes)?.length ? { nodes: loaded(nodes) } : {}),
          ...(loaded(ingressClasses) ? { ingressClasses: loaded(ingressClasses) } : {}),
          ...(podsLoaded
            ? {
                ...(shown("kube-system") ? { systemPods: k8s(pods.getAllByNs("kube-system")) } : {}),
                podsOf: (service: K8sObject) => {
                  const selector = Object.entries((service.spec?.selector ?? {}) as Record<string, string>);

                  if (!shown(service.metadata.namespace)) return undefined;

                  return selector.length
                    ? k8s(pods.getAllByNs(service.metadata.namespace ?? "")).filter((pod) =>
                        selector.every(([key, value]) => pod.metadata.labels?.[key] === value),
                      )
                    : [];
                },
              }
            : {}),
          ...extra,
        };
      },
      storedLists: () =>
        runInAction(() => {
          const pools = loaded(storeOf("metallb.io", "IPAddressPool"));
          const statuses = loaded(storeOf("metallb.io", "ServiceL2Status"));
          const bindings = loaded(storeOf("elbv2.k8s.aws", "TargetGroupBinding"));

          return {
            ...(pools?.length ? { metallbPools: pools } : {}),
            ...(statuses?.length ? { l2Statuses: statuses } : {}),
            ...(bindings ? { targetGroupBindings: bindings } : {}),
            routes: routeKinds.flatMap((kind) => loaded(storeOf("gateway.networking.k8s.io", kind)) ?? []),
          };
        }),
      versionOf: (group, kind) =>
        known().find((resource) => resource.group === group && resource.kind === kind)?.version,
      cloud: async () => {
        if (cloud && Date.now() - cloud.at < cloudTtlMs) return cloud.value;
        if (!clusterId) return undefined;

        try {
          const status = await requestFromChannel(getClusterCloudStatusChannel, clusterId);
          const value = status.state === "none" || status.state === "off" ? undefined : status.cloud;

          cloud = { value, at: Date.now() };

          return value;
        } catch {
          return undefined;
        }
      },
      get: (path, query) => api.get(path, query ? { query } : undefined),
    };
  },
});

export default loadBalancerEnvironmentInjectable;
