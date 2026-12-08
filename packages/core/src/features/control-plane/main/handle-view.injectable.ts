/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { controlPlaneViewChannel } from "../common/channels";
import controlPlaneMonitorsInjectable from "./control-plane-monitors.injectable";
import { buildView } from "./engine/build-view";

const handleControlPlaneViewInjectable = getRequestChannelListenerInjectable({
  id: "handle-control-plane-view",
  channel: controlPlaneViewChannel,
  getHandler: (di) => {
    const monitors = di.inject(controlPlaneMonitorsInjectable);

    return async ({ clusterId, range }) => {
      const monitor = await monitors.get(clusterId);

      if (!monitor) return undefined;

      monitor.touch();

      return buildView(monitor, clusterId, range);
    };
  },
});

export default handleControlPlaneViewInjectable;
