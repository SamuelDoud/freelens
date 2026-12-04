/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { reaction } from "mobx";
import { beforeMainFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import currentPathInjectable from "../../../renderer/routes/current-path.injectable";
import { shownMultiViewChannel } from "../common/channels";

/** Tells the main process which multiview the window shows, for the chats opened in its panes. */
const reportShownMultiViewInjectable = getInjectable({
  id: "skills-report-shown-multiview",
  instantiate: (di) => ({
    run: () => {
      const send = di.inject(sendMessageToChannelInjectionToken);
      const currentPath = di.inject(currentPathInjectable);

      reaction(
        () => /^\/multiview\/([^/]+)/.exec(currentPath.get())?.[1],
        (id) => send(shownMultiViewChannel, id ? { id } : null),
        { fireImmediately: true },
      );
    },
  }),
  injectionToken: beforeMainFrameStartsSecondInjectionToken,
});

export default reportShownMultiViewInjectable;
