/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import routeApiWritesInjectable from "./route-api-writes.injectable";

// Unit tests of the views fake the frame's API: its writes reach their fakes as they are. The
// pipeline has tests of its own.
export default getGlobalOverride(routeApiWritesInjectable, () => () => undefined);
