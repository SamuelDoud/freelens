/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import horizontalPodAutoscalerStoreInjectable from "../../../renderer/components/config-horizontal-pod-autoscalers/store.injectable";
import configMapStoreInjectable from "../../../renderer/components/config-maps/store.injectable";
import mutatingWebhookConfigurationStoreInjectable from "../../../renderer/components/config-mutating-webhook-configurations/mutating-webhook-configuration-store.injectable";
import podDisruptionBudgetStoreInjectable from "../../../renderer/components/config-pod-disruption-budgets/store.injectable";
import secretStoreInjectable from "../../../renderer/components/config-secrets/store.injectable";
import validatingWebhookConfigurationStoreInjectable from "../../../renderer/components/config-validating-webhook-configurations/validating-webhook-configuration-store.injectable";
import ingressClassStoreInjectable from "../../../renderer/components/network-ingresses/ingress-class-store.injectable";
import ingressStoreInjectable from "../../../renderer/components/network-ingresses/ingress-store.injectable";
import networkPolicyStoreInjectable from "../../../renderer/components/network-policies/store.injectable";
import serviceStoreInjectable from "../../../renderer/components/network-services/store.injectable";
import nodeStoreInjectable from "../../../renderer/components/nodes/store.injectable";
import persistentVolumeClaimStoreInjectable from "../../../renderer/components/storage-volume-claims/store.injectable";
import cronJobStoreInjectable from "../../../renderer/components/workloads-cronjobs/store.injectable";
import daemonSetStoreInjectable from "../../../renderer/components/workloads-daemonsets/store.injectable";
import deploymentStoreInjectable from "../../../renderer/components/workloads-deployments/store.injectable";
import podStoreInjectable from "../../../renderer/components/workloads-pods/store.injectable";
import statefulSetStoreInjectable from "../../../renderer/components/workloads-statefulsets/store.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { KubeObjectStore } from "../../../common/k8s-api/kube-object.store";
import type { ListName } from "../common/finding";

type StoreOf = KubeObjectStore<KubeObject, any, any>;

/** The store of each list the checks read, by the name `CheckInputs` gives that list. */
export type CheckStores = { readonly [List in ListName]: StoreOf };

/**
 * The lists loaded only while the Checks page is open, not in the background: Secrets can be many
 * and large (Helm keeps every release in one), and both are read by few checks.
 */
export const pageOnlyLists: ReadonlySet<ListName> = new Set<ListName>(["configMaps", "secrets"]);

const checkStoresInjectable = getInjectable({
  id: "cluster-check-stores",
  instantiate: (di): CheckStores => ({
    pods: di.inject(podStoreInjectable) as unknown as StoreOf,
    services: di.inject(serviceStoreInjectable) as unknown as StoreOf,
    ingresses: di.inject(ingressStoreInjectable) as unknown as StoreOf,
    ingressClasses: di.inject(ingressClassStoreInjectable) as unknown as StoreOf,
    persistentVolumeClaims: di.inject(persistentVolumeClaimStoreInjectable) as unknown as StoreOf,
    nodes: di.inject(nodeStoreInjectable) as unknown as StoreOf,
    deployments: di.inject(deploymentStoreInjectable) as unknown as StoreOf,
    statefulSets: di.inject(statefulSetStoreInjectable) as unknown as StoreOf,
    cronJobs: di.inject(cronJobStoreInjectable) as unknown as StoreOf,
    horizontalPodAutoscalers: di.inject(horizontalPodAutoscalerStoreInjectable) as unknown as StoreOf,
    podDisruptionBudgets: di.inject(podDisruptionBudgetStoreInjectable) as unknown as StoreOf,
    networkPolicies: di.inject(networkPolicyStoreInjectable) as unknown as StoreOf,
    validatingWebhookConfigurations: di.inject(validatingWebhookConfigurationStoreInjectable) as unknown as StoreOf,
    mutatingWebhookConfigurations: di.inject(mutatingWebhookConfigurationStoreInjectable) as unknown as StoreOf,
    configMaps: di.inject(configMapStoreInjectable) as unknown as StoreOf,
    secrets: di.inject(secretStoreInjectable) as unknown as StoreOf,
    daemonSets: di.inject(daemonSetStoreInjectable) as unknown as StoreOf,
  }),
});

export default checkStoresInjectable;
