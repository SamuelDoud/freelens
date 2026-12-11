/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { gpuViewChannel } from "../common/channels";
import gpuMonitorsInjectable from "./gpu-monitors.injectable";

const handleGpuViewInjectable = getRequestChannelListenerInjectable({
  id: "handle-gpu-view",
  channel: gpuViewChannel,
  getHandler: (di) => {
    const monitors = di.inject(gpuMonitorsInjectable);

    return (request) => monitors.get(request.clusterId)?.view(request);
  },
});

export default handleGpuViewInjectable;
