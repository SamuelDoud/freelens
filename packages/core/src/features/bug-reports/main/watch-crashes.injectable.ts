/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { onLoadOfApplicationInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import electronAppInjectable from "../../../main/electron-app/electron-app.injectable";
import recordCrashInjectable from "./record-crash.injectable";

/** The reasons Electron gives for a process that crashed, as opposed to one that quit or was killed */
export const crashReasons = new Set(["crashed", "oom", "abnormal-exit", "launch-failed", "integrity-failure"]);

/** Records the crashes of the window's page and of the GPU process as Electron reports them. */
const watchCrashesInjectable = getInjectable({
  id: "bug-reports-watch-crashes",
  instantiate: (di) => ({
    run: () => {
      const app = di.inject(electronAppInjectable);
      const recordCrash = di.inject(recordCrashInjectable);

      app.on("render-process-gone", (_event, _webContents, { reason, exitCode }) => {
        if (crashReasons.has(reason)) {
          void recordCrash({ process: "window", reason, exitCode, uptimeSeconds: process.uptime() });
        }
      });

      app.on("child-process-gone", (_event, { type, reason, exitCode }) => {
        if (type === "GPU" && crashReasons.has(reason)) {
          void recordCrash({ process: "gpu", reason, exitCode, uptimeSeconds: process.uptime() });
        }
      });
    },
  }),
  injectionToken: onLoadOfApplicationInjectionToken,
});

export default watchCrashesInjectable;
