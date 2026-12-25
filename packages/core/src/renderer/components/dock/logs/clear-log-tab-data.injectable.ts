/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import logStoreInjectable from "./store.injectable";
import logTabStoreInjectable from "./tab-store.injectable";

import type { TabId } from "../dock/store";

const clearLogTabDataInjectable = getInjectable({
  id: "clear-log-tab-data",

  instantiate: (di) => {
    const logTabStore = di.inject(logTabStoreInjectable);

    return (tabId: TabId): void => {
      logTabStore.clearData(tabId);
      // Injected on use: the root frame creates the dock store too, and has no Pod API.
      di.inject(logStoreInjectable).clearLogs(tabId);
    };
  },
});

export default clearLogTabDataInjectable;
