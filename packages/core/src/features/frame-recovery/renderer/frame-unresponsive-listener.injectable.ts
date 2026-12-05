/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { runInAction } from "mobx";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { frameUnresponsiveChannel } from "../common/channels";
import unresponsiveFramesInjectable from "./unresponsive-frames.injectable";

/** The window learns which cluster frames do not answer, to say so on their views. */
const frameUnresponsiveListenerInjectable = getMessageChannelListenerInjectable({
  id: "frame-recovery-frame-unresponsive",
  channel: frameUnresponsiveChannel,
  getHandler: (di) => {
    if (di.inject(currentlyInClusterFrameInjectable)) {
      return () => {};
    }

    const { since: unresponsive, dismissed } = di.inject(unresponsiveFramesInjectable);

    return ({ clusterId, since }) =>
      runInAction(() => {
        if (since === null) {
          unresponsive.delete(clusterId);
          dismissed.forEach((key) => key.startsWith(`${clusterId}:`) && dismissed.delete(key));
        } else {
          unresponsive.set(clusterId, since);
        }
      });
  },
});

export default frameUnresponsiveListenerInjectable;
