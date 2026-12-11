/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeApplicationIsLoadingInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import crashStoreInjectable from "./crash-store.injectable";

/** Keeps the last exceptions the main process survived, for the next report; they do not prompt. */
const keepRecentErrorsInjectable = getInjectable({
  id: "bug-reports-keep-recent-errors",
  instantiate: (di) => ({
    run: () => {
      process.on("uncaughtException", (error) => {
        try {
          di.inject(crashStoreInjectable).addRecentError(String(error?.stack ?? error));
        } catch {
          // Too early in the start to keep it: the log has it
        }
      });
    },
  }),
  injectionToken: beforeApplicationIsLoadingInjectionToken,
  causesSideEffects: true,
});

export default keepRecentErrorsInjectable;
