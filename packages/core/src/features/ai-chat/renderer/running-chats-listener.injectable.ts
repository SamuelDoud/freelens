/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { aiRunningChatsChannel } from "../common/channels";
import runningAiChatsInjectable from "./running-chats.injectable";

const runningAiChatsListenerInjectable = getMessageChannelListenerInjectable({
  id: "ai-running-chats-listener",
  channel: aiRunningChatsChannel,
  getHandler:
    (di) =>
    ({ count }) =>
      di.inject(runningAiChatsInjectable).set(count),
});

export default runningAiChatsListenerInjectable;
