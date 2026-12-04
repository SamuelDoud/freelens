/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import apiManagerInjectable from "../../../../common/k8s-api/api-manager/manager.injectable";
import { asyncComputed } from "../../../../common/utils/async-computed";
import multiViewDetailsObjectParamInjectable from "./multiview-details-object-param.injectable";

import type { CurrentKubeObject } from "../../../../renderer/components/kube-object-details/current-kube-object-in-details.injectable";

/** The object the details page names, from its cluster's store, as the details panel loads it. */
const multiViewDetailsObjectInjectable = getInjectable({
  id: "multiview-details-object",
  instantiate: (di) => {
    const param = di.inject(multiViewDetailsObjectParamInjectable);
    const apiManager = di.inject(apiManagerInjectable);

    return asyncComputed({
      betweenUpdates: "show-latest-value",

      async getValueFromObservedPromise(): Promise<CurrentKubeObject> {
        const path = param.get();
        const store = path ? apiManager.getStore(path) : undefined;

        if (!path || !store) {
          return undefined;
        }

        try {
          // The store's object follows the watch; one loaded here is a copy of the moment.
          return { object: store.getByPath(path) ?? (await store.loadFromPath(path)) };
        } catch (error) {
          return { error: String(error) };
        }
      },
    });
  },
});

export default multiViewDetailsObjectInjectable;
