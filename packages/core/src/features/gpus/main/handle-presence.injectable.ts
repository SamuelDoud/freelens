/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { gpuPresenceChannel } from "../common/channels";
import gpuClustersInjectable from "./gpu-clusters.injectable";

const handleGpuPresenceInjectable = getMessageChannelListenerInjectable({
  id: "handle-gpu-presence",
  channel: gpuPresenceChannel,
  getHandler: (di) => {
    const clusters = di.inject(gpuClustersInjectable);

    return ({ clusterId, gpuNodes }) => clusters.set(clusterId, gpuNodes);
  },
});

export default handleGpuPresenceInjectable;
