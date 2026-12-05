/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { beforeApplicationIsLoadingInjectionToken } from "@freelensapp/application";
import { logErrorInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { logUncaughtExceptions } from "./log-uncaught-exceptions";

const logUncaughtExceptionsInjectable = getInjectable({
  id: "log-uncaught-exceptions",
  instantiate: (di) => ({
    run: () => {
      logUncaughtExceptions(process, di.inject(logErrorInjectionToken));
    },
  }),
  injectionToken: beforeApplicationIsLoadingInjectionToken,
});

export default logUncaughtExceptionsInjectable;
