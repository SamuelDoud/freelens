/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import { reaction } from "mobx";
import clusterFrameContextForNamespacedResourcesInjectable from "../../cluster-frame-context/for-namespaced-resources.injectable";
import subscribeStoresInjectable from "../../kube-watch-api/subscribe-stores.injectable";
import podStoreInjectable from "./store.injectable";

import type { Disposer } from "@freelensapp/utilities";

/**
 * Keeps the pods of every namespace loaded, whatever is selected, for what counts the pods of a
 * node. It shares the watch of the lists while every namespace is selected, and otherwise the one of
 * the checks and of the other views that follow every namespace.
 */
const subscribeToPodsFromAllNamespacesInjectable = getInjectable({
  id: "subscribe-to-pods-from-all-namespaces",
  instantiate: (di) => {
    const podStore = di.inject(podStoreInjectable);
    const context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    const subscribeStores = di.inject(subscribeStoresInjectable);
    const showErrorNotification = di.inject(showErrorNotificationInjectable);

    return (): Disposer => {
      let unsubscribe: Disposer | undefined;
      const stopFollowingSelection = reaction(
        () => {
          const selected = new Set(context.contextNamespaces);

          return context.allNamespaces.every((namespace) => selected.has(namespace));
        },
        (isEverySelected) => {
          const previous = unsubscribe;

          // Before the previous one goes, so that the store keeps its pods
          unsubscribe = subscribeStores([podStore], {
            followAllNamespaces: !isEverySelected,
            retryFailedLoad: true,
            onLoadFailure: (error) => showErrorNotification(`Can not load Pods. ${String(error)}`),
          });
          previous?.();
        },
        { fireImmediately: true },
      );

      return () => {
        stopFollowingSelection();
        unsubscribe?.();
      };
    };
  },
});

export default subscribeToPodsFromAllNamespacesInjectable;
