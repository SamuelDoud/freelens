/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import { reduceStreamInProcess } from "./reduce-stream";
import reduceStreamInjectable from "./reduce-stream.injectable";

// Only the bundler starts the worker thread; tests parse in their own thread.
export default getGlobalOverride(reduceStreamInjectable, () => reduceStreamInProcess);
