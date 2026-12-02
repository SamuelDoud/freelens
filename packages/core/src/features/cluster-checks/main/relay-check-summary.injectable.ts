/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable, sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { clusterCheckSummaryChannel } from "../common/summary-channel";

// The frames of a window cannot message each other directly: what one sends
// reaches the main process, which passes it on to every frame.
const relayCheckSummaryInjectable = getMessageChannelListenerInjectable({
  id: "cluster-checks-relay-summary",
  channel: clusterCheckSummaryChannel,
  getHandler: (di) => {
    const send = di.inject(sendMessageToChannelInjectionToken);

    return (summary) => send(clusterCheckSummaryChannel, summary);
  },
});

export default relayCheckSummaryInjectable;
