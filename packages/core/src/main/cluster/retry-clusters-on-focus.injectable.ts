/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import clustersInjectable from "../../features/cluster/storage/common/clusters.injectable";
import electronAppInjectable from "../electron-app/electron-app.injectable";
import clusterConnectionInjectable from "./cluster-connection.injectable";

/**
 * A user who comes back to the window, after a login or a VPN, should not wait out the backoff of a
 * cluster that could not authenticate: each cluster in backoff is tried now, within its own limit.
 */
const retryClustersOnFocusInjectable = getInjectable({
  id: "retry-clusters-on-focus",
  instantiate: (di) => ({
    run: () => {
      const clusters = di.inject(clustersInjectable);

      di.inject(electronAppInjectable).on("browser-window-focus", () => {
        for (const cluster of clusters.get()) {
          void di.inject(clusterConnectionInjectable, cluster).retryNow();
        }
      });
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default retryClustersOnFocusInjectable;
