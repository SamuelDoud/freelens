/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import keepRecentErrorsInjectable from "./keep-recent-errors.injectable";

export default getGlobalOverride(keepRecentErrorsInjectable, () => ({ run: () => {} }));
