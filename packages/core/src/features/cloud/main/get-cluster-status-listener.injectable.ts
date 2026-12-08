/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getClusterCloudStatusChannel } from "../common/state";
import clusterCloudsInjectable from "./cluster-clouds.injectable";

const getClusterCloudStatusListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-cluster-cloud-status-listener",
  channel: getClusterCloudStatusChannel,
  getHandler: (di) => (clusterId) => di.inject(clusterCloudsInjectable).status(clusterId),
});

export default getClusterCloudStatusListenerInjectable;
