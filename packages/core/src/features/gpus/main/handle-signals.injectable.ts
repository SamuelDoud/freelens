/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { gpuSignalsChannel } from "../common/channels";
import { readGpuIdleSettings } from "../common/view";
import gpuMonitorsInjectable from "./gpu-monitors.injectable";

const handleGpuSignalsInjectable = getRequestChannelListenerInjectable({
  id: "handle-gpu-signals",
  channel: gpuSignalsChannel,
  getHandler: (di) => {
    const monitors = di.inject(gpuMonitorsInjectable);

    return ({ clusterId, idle }) => monitors.get(clusterId)?.signals(readGpuIdleSettings(idle));
  },
});

export default handleGpuSignalsInjectable;
