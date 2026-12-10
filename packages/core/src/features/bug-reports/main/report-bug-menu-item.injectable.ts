/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import showApplicationWindowInjectable from "../../../main/start-main-application/lens-window/show-application-window.injectable";
import applicationMenuItemInjectionToken from "../../application-menu/main/menu-items/application-menu-item-injection-token";
import { openComposerChannel } from "../common/channels";

const reportBugMenuItemInjectable = getInjectable({
  id: "report-bug-menu-item",

  instantiate: (di) => {
    const send = di.inject(sendMessageToChannelInjectionToken);
    const showApplicationWindow = di.inject(showApplicationWindowInjectable);

    return {
      kind: "clickable-menu-item" as const,
      parentId: "help",
      id: "report-bug",
      orderNumber: 24,
      label: "Report a bug…",

      onClick: async () => {
        await showApplicationWindow();
        send(openComposerChannel, {});
      },
    };
  },

  injectionToken: applicationMenuItemInjectionToken,
});

export default reportBugMenuItemInjectable;
