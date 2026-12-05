/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { framePingChannel, framePongChannel } from "../common/channels";

/**
 * A cluster frame answers the main process's ping. The answer can only come when the frame's main
 * thread is free, which is what the main process wants to know.
 */
const framePingListenerInjectable = getMessageChannelListenerInjectable({
  id: "frame-recovery-frame-ping",
  channel: framePingChannel,
  getHandler: (di) => {
    if (!di.inject(currentlyInClusterFrameInjectable)) {
      return () => {};
    }

    const send = di.inject(sendMessageToChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable);

    return ({ seq }) => {
      if (clusterId) {
        send(framePongChannel, { clusterId, seq });
      }
    };
  },
});

export default framePingListenerInjectable;
