/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getAiRunningChatsChannel } from "../common/channels";
import aiChatHostInjectable from "./chat-host.injectable";

const getRunningAiChatsListenerInjectable = getRequestChannelListenerInjectable({
  id: "ai-chat-get-running-listener",
  channel: getAiRunningChatsChannel,
  getHandler: (di) => () => di.inject(aiChatHostInjectable).runningCount(),
});

export default getRunningAiChatsListenerInjectable;
