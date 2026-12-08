/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getCloudPostureChannel } from "../common/state";
import clusterCloudsInjectable from "./cluster-clouds.injectable";

const getCloudPostureListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-cloud-posture-listener",
  channel: getCloudPostureChannel,
  getHandler: (di) => (clusterId) => di.inject(clusterCloudsInjectable).posture(clusterId),
});

export default getCloudPostureListenerInjectable;
