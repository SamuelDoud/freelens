/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import powerMonitorInjectable from "../../../main/electron-app/features/power-monitor.injectable";
import { heartbeatIntervalMs } from "./frame-heartbeat";
import frameHeartbeatInjectable from "./frame-heartbeat.injectable";

/** Pings the cluster frames, so that one that stops answering is noticed and the window can say so. */
const startFrameHeartbeatInjectable = getInjectable({
  id: "frame-recovery-start-frame-heartbeat",
  instantiate: (di) => ({
    run: () => {
      const heartbeat = di.inject(frameHeartbeatInjectable);

      setInterval(() => heartbeat.tick(), heartbeatIntervalMs).unref();
      di.inject(powerMonitorInjectable).on("resume", () => heartbeat.restartCounts());
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default startFrameHeartbeatInjectable;
