/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { openComposerChannel } from "../common/channels";
import openBugReportComposerInjectable from "./open-bug-report-composer.injectable";

const openComposerListenerInjectable = getMessageChannelListenerInjectable({
  id: "bug-reports-open-composer",
  channel: openComposerChannel,
  getHandler: (di) => {
    const inClusterFrame = di.inject(currentlyInClusterFrameInjectable);

    return ({ crashId }) => {
      if (!inClusterFrame) {
        di.inject(openBugReportComposerInjectable)(crashId);
      }
    };
  },
});

export default openComposerListenerInjectable;
