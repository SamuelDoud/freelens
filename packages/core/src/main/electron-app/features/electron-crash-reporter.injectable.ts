/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { crashReporter } from "electron";

const electronCrashReporterInjectable = getInjectable({
  id: "electron-crash-reporter",
  instantiate: () => crashReporter,
  causesSideEffects: true,
});

export default electronCrashReporterInjectable;
