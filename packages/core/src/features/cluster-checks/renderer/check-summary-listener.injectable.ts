/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { runInAction } from "mobx";
import currentlyInClusterFrameInjectable from "../../../renderer/routes/currently-in-cluster-frame.injectable";
import { clusterCheckSummaryChannel } from "../common/summary-channel";
import clusterCheckSummariesInjectable from "./check-summaries.injectable";

/** The main frame takes note of what each cluster frame's checks found. */
const clusterCheckSummaryListenerInjectable = getMessageChannelListenerInjectable({
  id: "cluster-checks-summary",
  channel: clusterCheckSummaryChannel,
  getHandler: (di) => {
    const inClusterFrame = di.inject(currentlyInClusterFrameInjectable);

    return (summary) => {
      if (!inClusterFrame) {
        runInAction(() => di.inject(clusterCheckSummariesInjectable).set(summary.clusterId, summary));
      }
    };
  },
});

export default clusterCheckSummaryListenerInjectable;
