/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import clusterFramesInjectable from "../../../common/cluster-frames.injectable";
import { framePingChannel, frameUnresponsiveChannel } from "../common/channels";
import { FrameHeartbeat } from "./frame-heartbeat";
import isWindowVisibleInjectable from "./is-window-visible.injectable";

const frameHeartbeatInjectable = getInjectable({
  id: "frame-recovery-frame-heartbeat",
  instantiate: (di) => {
    const clusterFrames = di.inject(clusterFramesInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);
    const isWindowVisible = di.inject(isWindowVisibleInjectable);

    return new FrameHeartbeat({
      getFrames: () => clusterFrames.entries(),
      ping: (seq) => send(framePingChannel, { seq }),
      isWindowVisible,
      now: () => Date.now(),
      warn: (clusterId, silentMs) =>
        logger.warn(`[FRAME-HEARTBEAT]: the frame of clusterId=${clusterId} has not answered for ${silentMs} ms`),
      unresponsive: (clusterId, since) => {
        logger.warn(`[FRAME-HEARTBEAT]: the frame of clusterId=${clusterId} is not responding, since ${since}`);
        send(frameUnresponsiveChannel, { clusterId, since });
      },
      responsive: (clusterId) => send(frameUnresponsiveChannel, { clusterId, since: null }),
    });
  },
});

export default frameHeartbeatInjectable;
