/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import kubeObjectDeleteServiceInjectable from "../kube-object-menu/kube-object-delete-service.injectable";
import namespaceStoreInjectable from "./store.injectable";

import type { Namespace } from "@freelensapp/kube-object";

export type RequestDeleteNormalNamespace = (namespace: Namespace) => Promise<void>;

const requestDeleteNormalNamespaceInjectable = getInjectable({
  id: "request-delete-normal-namespace",
  instantiate: (di): RequestDeleteNormalNamespace => {
    const namespaceStore = di.inject(namespaceStoreInjectable);
    const deleteService = di.inject(kubeObjectDeleteServiceInjectable);

    // Through the change pipeline: a lock on the namespace is asked about, and the deletion recorded.
    return async (namespace) => {
      const result = await deleteService.delete(namespace, "delete");

      if (result.outcome.result === "succeeded") {
        namespaceStore.clearSelected(namespace.getName());
      }
    };
  },
});

export default requestDeleteNormalNamespaceInjectable;
