/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import isWindowVisibleInjectable from "./is-window-visible.injectable";

export default getGlobalOverride(isWindowVisibleInjectable, () => () => true);
