/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import assert from "node:assert";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, computed, reaction } from "mobx";
import { createMayListByReview } from "../../common/cluster/namespace-list-access";
import { createForbiddenNamespaces } from "../../common/k8s-api/forbidden-namespaces";
import { createNamespaceWatchBudget, namespacePollIntervalMs } from "../../common/k8s-api/namespace-watch-budget";
import { formatKubeApiResource } from "../../common/rbac";
import selectedNamespacesStorageInjectable from "../../features/namespace-filtering/renderer/storage.injectable";
import namespaceStoreInjectable from "../components/namespaces/store.injectable";
import hostedClusterInjectable from "./hosted-cluster.injectable";

import type { ClusterContext } from "./cluster-frame-context";

const clusterFrameContextForNamespacedResourcesInjectable = getInjectable({
  id: "cluster-frame-context-for-namespaced-resources",

  instantiate: (di): ClusterContext => {
    const cluster = di.inject(hostedClusterInjectable);
    const namespaceStore = di.inject(namespaceStoreInjectable);
    const selectedNamespacesStorage = di.inject(selectedNamespacesStorageInjectable);

    assert(cluster, "This can only be injected within a cluster frame");

    // Every sync of the cluster and every event of a Namespace gives the names anew, mostly the same
    // ones. Readers start again for a new array: the Helm releases are listed again, and every list
    // filters its items again.
    const allNamespaces = computed(
      () => {
        // user given list of namespaces
        if (cluster.accessibleNamespaces.length) {
          return cluster.accessibleNamespaces.slice();
        }

        if (namespaceStore.items.length > 0) {
          // namespaces from kubernetes api
          return namespaceStore.items.map((namespace) => namespace.getName());
        }

        // fallback to cluster resolved namespaces because we could not load list
        return cluster.allowedNamespaces.slice();
      },
      { equals: compareStructural },
    );
    const contextNamespaces = computed(() => {
      const selectedNamespaces = selectedNamespacesStorage.get();

      return selectedNamespaces.length > 0 ? selectedNamespaces : allNamespaces.get();
    });
    const hasSelectedAll = computed(() => {
      const namespaces = new Set(contextNamespaces.get());

      return (
        allNamespaces.get().length > 1 &&
        cluster.accessibleNamespaces.length === 0 &&
        allNamespaces.get().every((ns) => namespaces.has(ns))
      );
    });

    const mayListByReview = createMayListByReview(
      () => cluster.namespaceListAccess.get(),
      () => cluster.knownResources.filter((resource) => resource.namespaced).map(formatKubeApiResource),
    );

    // What a store was refused is believed for a while; a change of what the user may do voids it.
    const forbiddenNamespaces = createForbiddenNamespaces();

    reaction(
      () => [
        cluster.isGlobalListEnabled.get(),
        [...cluster.globalListResources],
        cluster.allowedNamespaces.slice(),
        cluster.accessibleNamespaces.slice(),
        cluster.namespaceListAccess.get(),
      ],
      () => forbiddenNamespaces.clear(),
    );

    return {
      mayList: (resource, namespace) =>
        mayListByReview(resource, namespace) && forbiddenNamespaces.mayList(resource, namespace),
      noteForbidden: forbiddenNamespaces.note,
      isLoadingAll: (namespaces) =>
        allNamespaces.get().length > 1 &&
        cluster.accessibleNamespaces.length === 0 &&
        allNamespaces.get().every((ns) => namespaces.includes(ns)),
      isGlobalWatchEnabled: (resource) =>
        cluster.isGlobalWatchEnabled.get() ||
        (resource !== undefined && cluster.globalWatchResources.has(formatKubeApiResource(resource))),
      isGlobalListEnabled: (resource) =>
        cluster.isGlobalListEnabled.get() ||
        (resource !== undefined && cluster.globalListResources.has(formatKubeApiResource(resource))),
      namespaceWatchBudget: createNamespaceWatchBudget({
        onExhausted: (limit) =>
          console.info(
            `[CLUSTER-FRAME]: ${limit} namespaces are watched one by one; further namespaces are listed again every ${namespacePollIntervalMs / 1000} seconds instead`,
          ),
      }),
      get allNamespaces() {
        return allNamespaces.get();
      },
      get contextNamespaces() {
        return contextNamespaces.get();
      },
      get hasSelectedAll() {
        return hasSelectedAll.get();
      },
    };
  },
});

export default clusterFrameContextForNamespacedResourcesInjectable;
