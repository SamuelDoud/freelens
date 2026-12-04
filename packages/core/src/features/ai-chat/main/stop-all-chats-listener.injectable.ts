/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { stopAllAiChatsChannel } from "../common/channels";
import aiChatHostInjectable from "./chat-host.injectable";

const stopAllAiChatsListenerInjectable = getRequestChannelListenerInjectable({
  id: "ai-chat-stop-all-listener",
  channel: stopAllAiChatsChannel,
  getHandler: (di) => () => di.inject(aiChatHostInjectable).stopAll(),
});

export default stopAllAiChatsListenerInjectable;
