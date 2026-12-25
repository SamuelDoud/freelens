/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { terminalFontInjectionToken } from "./token";

const robotoMonoTerminalFontInjectable = getInjectable({
  id: "roboto-mono-terminal-font",
  instantiate: () => ({
    name: "RobotoMono",
  }),
  injectionToken: terminalFontInjectionToken,
});

export default robotoMonoTerminalFontInjectable;
