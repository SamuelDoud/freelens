/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { controlPlanePauseChannel } from "../common/channels";
import controlPlaneMonitorsInjectable from "./control-plane-monitors.injectable";

const handleControlPlanePauseInjectable = getMessageChannelListenerInjectable({
  id: "handle-control-plane-pause",
  channel: controlPlanePauseChannel,
  getHandler: (di) => {
    const monitors = di.inject(controlPlaneMonitorsInjectable);

    return ({ clusterId }) => monitors.existing(clusterId)?.pause();
  },
});

export default handleControlPlanePauseInjectable;
