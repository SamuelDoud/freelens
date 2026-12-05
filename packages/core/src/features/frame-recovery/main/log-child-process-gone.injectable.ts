/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeElectronIsReadyInjectionToken } from "@freelensapp/application-for-electron-main";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import electronAppInjectable from "../../../main/electron-app/electron-app.injectable";
import electronCrashReporterInjectable from "../../../main/electron-app/features/electron-crash-reporter.injectable";
import { describeChildProcessGone, isExpectedExit } from "./describe-child-process-gone";

/**
 * Leaves a trace of every renderer, GPU or utility process that dies, with the reason Electron
 * gives. Minidumps stay on this machine: nothing is uploaded.
 */
const logChildProcessGoneInjectable = getInjectable({
  id: "frame-recovery-log-child-process-gone",
  instantiate: (di) => ({
    run: () => {
      const app = di.inject(electronAppInjectable);
      const logger = di.inject(loggerInjectionToken);

      di.inject(electronCrashReporterInjectable).start({ uploadToServer: false });

      app.on("child-process-gone", (_event, details) => {
        if (!isExpectedExit(details)) {
          logger.error(`[CRASH]: ${describeChildProcessGone(details)}`);
        }
      });
    },
  }),
  injectionToken: beforeElectronIsReadyInjectionToken,
});

export default logChildProcessGoneInjectable;
