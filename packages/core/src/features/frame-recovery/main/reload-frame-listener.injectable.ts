/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import clusterFramesInjectable from "../../../common/cluster-frames.injectable";
import getCurrentApplicationWindowInjectable from "../../../main/start-main-application/lens-window/application-window/get-current-application-window.injectable";
import { reloadFrameChannel } from "../common/channels";
import { chooseFrameReload } from "./choose-frame-reload";
import frameProcessesInjectable from "./frame-processes.injectable";

/**
 * The user asked for a cluster frame that does not answer to be replaced. Its process is ended, and
 * the window replaces the frame as it does after a crash; when other frames share the process, the
 * window is reloaded instead.
 */
const reloadFrameListenerInjectable = getMessageChannelListenerInjectable({
  id: "frame-recovery-reload-frame",
  channel: reloadFrameChannel,
  getHandler: (di) => {
    const clusterFrames = di.inject(clusterFramesInjectable);
    const processes = di.inject(frameProcessesInjectable);
    const logger = di.inject(loggerInjectionToken);
    const getCurrentApplicationWindow = di.inject(getCurrentApplicationWindowInjectable);

    return ({ clusterId }) => {
      const frame = clusterFrames.get(clusterId);

      if (!frame) {
        return;
      }

      const target = processes.osProcessIdOf(frame);
      const others = [
        ...[...clusterFrames].filter(([id]) => id !== clusterId).map(([, other]) => processes.osProcessIdOf(other)),
        ...processes.windowProcessIds(),
      ];

      if (chooseFrameReload(target, others) === "kill-process" && target !== undefined) {
        logger.warn(`[FRAME-HEARTBEAT]: ending process ${target} of the frame of clusterId=${clusterId} on request`);

        try {
          processes.kill(target);

          return;
        } catch (error) {
          logger.error(`[FRAME-HEARTBEAT]: could not end process ${target}: ${error}`);
        }
      }

      logger.warn(`[FRAME-HEARTBEAT]: reloading the window for the frame of clusterId=${clusterId}`);
      getCurrentApplicationWindow()?.reload();
    };
  },
});

export default reloadFrameListenerInjectable;
