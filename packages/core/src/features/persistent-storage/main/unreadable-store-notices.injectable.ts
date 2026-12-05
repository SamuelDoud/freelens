/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";

export interface UnreadableStoreNotice {
  readonly filePath: string;
  readonly backupPath: string;
  readonly reason: string;
}

/** Stores set aside during start-up, waiting to be reported once the app is up. */
const unreadableStoreNoticesInjectable = getInjectable({
  id: "unreadable-store-notices",
  instantiate: () => [] as UnreadableStoreNotice[],
});

export default unreadableStoreNoticesInjectable;
