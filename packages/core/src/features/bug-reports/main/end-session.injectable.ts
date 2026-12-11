/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { onQuitOfBackEndInjectionToken } from "../../../main/start-main-application/runnable-tokens/phases";
import sessionMarkerInjectable from "./session-marker.injectable";

const endSessionInjectable = getInjectable({
  id: "bug-reports-end-session",
  instantiate: (di) => ({
    run: () => {
      di.inject(sessionMarkerInjectable).end();
    },
  }),
  injectionToken: onQuitOfBackEndInjectionToken,
});

export default endSessionInjectable;
