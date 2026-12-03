/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { aiChangeApprovalChannel } from "../common/channels";
import aiChatHostInjectable from "./chat-host.injectable";

const aiChangeApprovalListenerInjectable = getRequestChannelListenerInjectable({
  id: "ai-chat-change-approval-listener",
  channel: aiChangeApprovalChannel,
  getHandler: (di) => (request) => di.inject(aiChatHostInjectable).approveChange(request),
});

export default aiChangeApprovalListenerInjectable;
