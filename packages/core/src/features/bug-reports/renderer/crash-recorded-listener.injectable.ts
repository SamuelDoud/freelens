/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { crashRecordedChannel } from "../common/channels";
import offerCrashReportsInjectable from "./offer-crash-reports.injectable";

const crashRecordedListenerInjectable = getMessageChannelListenerInjectable({
  id: "bug-reports-crash-recorded",
  channel: crashRecordedChannel,
  getHandler: (di) => {
    const inClusterFrame = di.inject(currentlyInClusterFrameInjectable);

    return () => {
      if (!inClusterFrame) {
        void di.inject(offerCrashReportsInjectable)();
      }
    };
  },
});

export default crashRecordedListenerInjectable;
