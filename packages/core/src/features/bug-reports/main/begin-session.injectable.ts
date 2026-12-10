/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeApplicationIsLoadingInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import { buildVersionInitializable } from "../../vars/build-version/common/token";
import sessionMarkerInjectable from "./session-marker.injectable";

/** Marks the session as running as early as it can, so that a crash at start is caught too. */
const beginSessionInjectable = getInjectable({
  id: "bug-reports-begin-session",
  instantiate: (di) => ({
    run: () => {
      const marker = di.inject(sessionMarkerInjectable);

      void marker.begin(di.inject(buildVersionInitializable.stateToken), process.pid);
      process.once("exit", () => marker.end());
    },
  }),
  injectionToken: beforeApplicationIsLoadingInjectionToken,
});

export default beginSessionInjectable;
