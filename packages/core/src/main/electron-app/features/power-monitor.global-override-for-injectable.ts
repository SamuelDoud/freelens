/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { EventEmitter } from "node:events";
import { getGlobalOverride } from "@freelensapp/test-utils";
import powerMonitorInjectable from "./power-monitor.injectable";

export default getGlobalOverride(powerMonitorInjectable, () => new EventEmitter() as unknown as Electron.PowerMonitor);
