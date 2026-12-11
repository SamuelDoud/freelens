/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { reaction } from "mobx";
import clusterCloudsInjectable from "../../cloud/main/cluster-clouds.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { loadBalancerSweepChannel } from "../common/channels";
import { LoadBalancerHealth } from "./load-balancer-health";

const loadBalancerHealthInjectable = getInjectable({
  id: "load-balancer-health",
  instantiate: (di) => {
    const clusterClouds = di.inject(clusterCloudsInjectable);
    const getClusterById = di.inject(getClusterByIdInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);

    return new LoadBalancerHealth({
      forCluster: (clusterId) => clusterClouds.forCluster(clusterId, "load-balancers"),
      onDisconnect: (clusterId, callback) => {
        const cluster = getClusterById(clusterId);

        return cluster
          ? reaction(
              () => cluster.disconnected.get(),
              (disconnected) => disconnected && callback(),
            )
          : () => {};
      },
      publish: (clusterId, report) => send(loadBalancerSweepChannel, { clusterId, report }),
      now: () => Date.now(),
      logInfo: (message) => logger.info(message),
    });
  },
});

export default loadBalancerHealthInjectable;
