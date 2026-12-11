/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import offerCrashReportsOnStartInjectable from "./offer-crash-reports-on-start.injectable";

export default getGlobalOverride(offerCrashReportsOnStartInjectable, () => ({ run: () => {} }));
