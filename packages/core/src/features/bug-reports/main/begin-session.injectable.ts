/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeApplicationIsLoadingInjectionToken } from "@freelensapp/application";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import sessionMarkerInjectable from "./session-marker.injectable";

/** Marks the session as running as early as it can, so that a crash at start is caught too. */
const beginSessionInjectable = getInjectable({
  id: "bug-reports-begin-session",
  instantiate: (di) => ({
    run: () => {
      // Nothing here may keep Freelens from starting
      try {
        const marker = di.inject(sessionMarkerInjectable);

        void marker.begin(process.pid);
        process.once("exit", () => marker.end());
      } catch (error) {
        di.inject(loggerInjectionToken).warn(`[BUG-REPORTS]: cannot mark the session: ${error}`);
      }
    },
  }),
  injectionToken: beforeApplicationIsLoadingInjectionToken,
});

export default beginSessionInjectable;
