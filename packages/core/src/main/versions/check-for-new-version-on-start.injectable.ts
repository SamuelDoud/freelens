/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import latestReleaseInjectable from "./latest-release.injectable";

/**
 * Long after the start, so that the check never competes with connecting to clusters; once per
 * start, and only when the last check is a day old. Nothing checks again while the app is idle.
 */
export const checkDelayMs = 10 * 60 * 1000;

const checkForNewVersionOnStartInjectable = getInjectable({
  id: "check-for-new-version-on-start",
  instantiate: (di) => ({
    run: () => {
      const latestRelease = di.inject(latestReleaseInjectable);

      setTimeout(() => void latestRelease.refreshIfStale(), checkDelayMs).unref();
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
  causesSideEffects: true,
});

export default checkForNewVersionOnStartInjectable;
