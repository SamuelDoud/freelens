/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import checkForNewVersionOnStartInjectable from "./check-for-new-version-on-start.injectable";

export default getGlobalOverride(checkForNewVersionOnStartInjectable, () => ({ run: () => {} }));
