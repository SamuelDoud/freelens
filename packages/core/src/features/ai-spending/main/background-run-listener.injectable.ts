/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import aiChatHostInjectable from "../../ai-chat/main/chat-host.injectable";
import { aiBackgroundRunChannel } from "../common/state";

/** Runs background work for a cluster frame, through the chat host, metered and limited. */
const aiBackgroundRunListenerInjectable = getRequestChannelListenerInjectable({
  id: "ai-background-run-listener",
  channel: aiBackgroundRunChannel,
  getHandler: (di) => (request) => di.inject(aiChatHostInjectable).runBackground(request),
});

export default aiBackgroundRunListenerInjectable;
