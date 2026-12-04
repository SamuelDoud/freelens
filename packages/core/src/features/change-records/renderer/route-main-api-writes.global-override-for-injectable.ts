/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import routeMainApiWritesInjectable from "./route-main-api-writes.injectable";

// Unit tests of the views fake the main process: helm and kubectl apply reach their fakes as they are.
export default getGlobalOverride(routeMainApiWritesInjectable, () => () => undefined);
