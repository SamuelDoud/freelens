/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { showErrorNotificationInjectable, showInfoNotificationInjectable } from "@freelensapp/notifications";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { cloudNoticeChannel } from "../common/state";

/** Billed cloud reads crossed 80% or 100% of the limit: told once, by the main window rather than by every cluster frame. */
const cloudNoticeListenerInjectable = getMessageChannelListenerInjectable({
  id: "cloud-notice",
  channel: cloudNoticeChannel,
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

export default cloudNoticeListenerInjectable;
