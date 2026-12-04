/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable, lifecycleEnum } from "@ogre-tools/injectable";

import type { Cluster } from "../../../common/cluster/cluster";

/**
 * Whether the cluster's proxy goes to its Freelens server, and how: the kubeconfig overlay that
 * replaces the cluster's server address and certificate authority, read before the user's own
 * kubeconfig. The user's credentials stay in their kubeconfig and are never copied.
 */
export interface FreelensServerRoute {
  readonly overlayPath: string | undefined;
  /** Whether the server serves the shared Pods rows, which the rows requests then go to. */
  readonly rows: boolean;
  set(route: { overlayPath: string; rows: boolean } | undefined): void;
}

const freelensServerRouteInjectable = getInjectable({
  id: "freelens-server-route",
  instantiate: (): FreelensServerRoute => {
    let current: { overlayPath: string; rows: boolean } | undefined;

    return {
      get overlayPath() {
        return current?.overlayPath;
      },
      get rows() {
        return current?.rows ?? false;
      },
      set: (route) => {
        current = route;
      },
    };
  },
  lifecycle: lifecycleEnum.keyedSingleton({
    getInstanceKey: (di, cluster: Cluster) => cluster.id,
  }),
});

export default freelensServerRouteInjectable;
