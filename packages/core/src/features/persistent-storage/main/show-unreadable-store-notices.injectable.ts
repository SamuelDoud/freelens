/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import showMessagePopupInjectable from "../../../main/electron-app/features/show-message-popup.injectable";
import unreadableStoreNoticesInjectable from "./unreadable-store-notices.injectable";

const showUnreadableStoreNoticesInjectable = getInjectable({
  id: "show-unreadable-store-notices",
  instantiate: (di) => {
    const notices = di.inject(unreadableStoreNoticesInjectable);
    const showMessagePopup = di.inject(showMessagePopupInjectable);

    return {
      run: () => {
        const pending = notices.splice(0);

        if (pending.length === 0) {
          return;
        }

        const detail = pending
          .map(
            ({ filePath, backupPath, reason }) =>
              `Freelens could not read ${filePath} (${reason}); it kept it as ${backupPath} and started with defaults for it.`,
          )
          .join("\n\n");

        void showMessagePopup("Freelens", "A settings file could not be read", detail, { type: "warning" });
      },
    };
  },
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default showUnreadableStoreNoticesInjectable;
