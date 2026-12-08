/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { controlPlaneStatusChannel } from "../common/channels";
import controlPlaneStatusProbeInjectable from "./status-probe.injectable";

const handleControlPlaneStatusInjectable = getRequestChannelListenerInjectable({
  id: "handle-control-plane-status",
  channel: controlPlaneStatusChannel,
  getHandler: (di) => {
    const probe = di.inject(controlPlaneStatusProbeInjectable);

    return ({ clusterId }) => probe(clusterId);
  },
});

export default handleControlPlaneStatusInjectable;
