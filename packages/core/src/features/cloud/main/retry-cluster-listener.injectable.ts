/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { retryClusterCloudChannel } from "../common/state";
import clusterCloudsInjectable from "./cluster-clouds.injectable";

const retryClusterCloudListenerInjectable = getRequestChannelListenerInjectable({
  id: "retry-cluster-cloud-listener",
  channel: retryClusterCloudChannel,
  getHandler: (di) => (clusterId) => di.inject(clusterCloudsInjectable).retry(clusterId),
});

export default retryClusterCloudListenerInjectable;
