/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { beforeMainFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import offerCrashReportsInjectable from "./offer-crash-reports.injectable";

/** Once the window is up: crashes of the previous session, or of this window before it reloaded. */
export const offerDelayMs = 3000;

const offerCrashReportsOnStartInjectable = getInjectable({
  id: "bug-reports-offer-on-start",
  instantiate: (di) => ({
    run: () => {
      const offer = di.inject(offerCrashReportsInjectable);

      setTimeout(() => void offer(), offerDelayMs);
    },
  }),
  injectionToken: beforeMainFrameStartsSecondInjectionToken,
  causesSideEffects: true,
});

export default offerCrashReportsOnStartInjectable;
