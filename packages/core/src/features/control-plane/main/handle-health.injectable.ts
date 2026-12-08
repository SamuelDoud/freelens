/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { controlPlaneHealthChannel } from "../common/channels";
import controlPlaneMonitorsInjectable from "./control-plane-monitors.injectable";
import { buildHealthReport } from "./engine/health-report";

const handleControlPlaneHealthInjectable = getRequestChannelListenerInjectable({
  id: "handle-control-plane-health",
  channel: controlPlaneHealthChannel,
  getHandler: (di) => {
    const monitors = di.inject(controlPlaneMonitorsInjectable);

    return async ({ clusterId, window, component }) => {
      const monitor = await monitors.get(clusterId);

      if (!monitor) return undefined;

      await monitor.sampleForReport();

      return buildHealthReport(monitor, window, component, Date.now());
    };
  },
});

export default handleControlPlaneHealthInjectable;
