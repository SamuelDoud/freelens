/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { terminalFontInjectionToken } from "./token";

const spaceMonoTerminalFontInjectable = getInjectable({
  id: "space-mono-terminal-font",
  instantiate: () => ({
    name: "SpaceMono",
    alias: "Space Mono",
  }),
  injectionToken: terminalFontInjectionToken,
});

export default spaceMonoTerminalFontInjectable;
