/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, reaction } from "mobx";
import clusterFrameContextForNamespacedResourcesInjectable from "../../../../renderer/cluster-frame-context/for-namespaced-resources.injectable";
import hostedClusterInjectable from "../../../../renderer/cluster-frame-context/hosted-cluster.injectable";
import freelensServerOfHostedClusterInjectable from "../../../freelens-server/renderer/freelens-server-of-hosted-cluster.injectable";
import { apiRowsPrefix } from "../../common/api-rows-prefix";
import rowsServiceEnabledInjectable from "../../common/rows-service-enabled.injectable";
import { PodRowStore } from "./pod-row-store";

/** The rows of the Pods list, from the rows service of the cluster of this frame. */
const podRowStoreInjectable = getInjectable({
  id: "pod-row-store",
  instantiate: (di) => {
    const context = di.inject(clusterFrameContextForNamespacedResourcesInjectable);
    const hostedCluster = di.inject(hostedClusterInjectable);

    const enabled = di.inject(rowsServiceEnabledInjectable);
    const server = di.inject(freelensServerOfHostedClusterInjectable);
    const store = new PodRowStore({
      fetch: (input, init) => globalThis.fetch(input, init),
      baseUrl: apiRowsPrefix,
      getContextNamespaces: () => context.contextNamespaces,
      hideCompletedPods: () => hostedCluster?.preferences.hideCompletedPods ?? false,
    });

    // Turning the option off and on again, or moving to or from a Freelens server, tries the rows again
    reaction(
      () => [enabled.get(), server.get().has("rows")],
      () => store.resetUnavailable(),
      { equals: compareStructural },
    );

    return store;
  },
});

export default podRowStoreInjectable;
