/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import electronCrashReporterInjectable from "./electron-crash-reporter.injectable";

export default getGlobalOverride(
  electronCrashReporterInjectable,
  () => ({ start: () => {} }) as unknown as Electron.CrashReporter,
);
