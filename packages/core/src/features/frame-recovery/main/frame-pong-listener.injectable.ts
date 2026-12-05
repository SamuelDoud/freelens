/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { framePongChannel } from "../common/channels";
import frameHeartbeatInjectable from "./frame-heartbeat.injectable";

const framePongListenerInjectable = getMessageChannelListenerInjectable({
  id: "frame-recovery-frame-pong",
  channel: framePongChannel,
  getHandler: (di) => {
    const heartbeat = di.inject(frameHeartbeatInjectable);

    return ({ clusterId }) => heartbeat.onPong(clusterId);
  },
});

export default framePongListenerInjectable;
