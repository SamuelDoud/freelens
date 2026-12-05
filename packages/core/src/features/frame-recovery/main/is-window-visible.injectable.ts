/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { BrowserWindow } from "electron";

/** Whether a window is on screen: shown, and not minimized. */
const isWindowVisibleInjectable = getInjectable({
  id: "frame-recovery-is-window-visible",
  instantiate: () => () =>
    BrowserWindow.getAllWindows().some(
      (window) => !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
    ),
});

export default isWindowVisibleInjectable;
