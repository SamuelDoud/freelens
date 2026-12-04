/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showInfoNotificationInjectable } from "@freelensapp/notifications";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { aiSpendingNoticeChannel } from "../common/state";

/** A limit crossed 50%, 80% or 100%: told once, by the main window rather than by every cluster frame. */
const aiSpendingNoticeListenerInjectable = getMessageChannelListenerInjectable({
  id: "ai-spending-notice",
  channel: aiSpendingNoticeChannel,
  getHandler: (di) => {
    const inClusterFrame = di.inject(currentlyInClusterFrameInjectable);

    return ({ text, level }) => {
      if (inClusterFrame) {
        return;
      }

      if (level === "error") {
        di.inject(showErrorNotificationInjectable)(text);
      } else {
        di.inject(showInfoNotificationInjectable)(text);
      }
    };
  },
});

export default aiSpendingNoticeListenerInjectable;
