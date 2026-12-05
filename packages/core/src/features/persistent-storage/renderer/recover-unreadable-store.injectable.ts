/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { recoverUnreadableStoreInjectionToken } from "../common/recover-unreadable-store";

import type { RecoverUnreadableStore } from "../common/recover-unreadable-store";

// Main loads every store before the renderer starts, so an unreadable file
// here is not for the renderer to set aside.
const recoverUnreadableStoreInjectable = getInjectable({
  id: "recover-unreadable-store",
  instantiate: (): RecoverUnreadableStore => (filePath, reason) => {
    throw new Error(`${filePath} is unreadable: ${reason}`);
  },
  injectionToken: recoverUnreadableStoreInjectionToken,
});

export default recoverUnreadableStoreInjectable;
