/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectionToken } from "@ogre-tools/injectable";

/**
 * Sets a settings file that cannot be used aside, so that the store can start
 * from its defaults, and returns where the file went.
 *
 * Throws when the file cannot be set aside.
 */
export type RecoverUnreadableStore = (filePath: string, reason: string) => string;

export const recoverUnreadableStoreInjectionToken = getInjectionToken<RecoverUnreadableStore>({
  id: "recover-unreadable-store-token",
});
