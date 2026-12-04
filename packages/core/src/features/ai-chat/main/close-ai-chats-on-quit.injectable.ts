/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { onQuitOfBackEndInjectionToken } from "../../../main/start-main-application/runnable-tokens/phases";
import aiChatHostInjectable from "./chat-host.injectable";
import aiMcpServerInjectable from "./mcp-server.injectable";

// The agents are child processes of the application: without this they outlive it until they next
// write to a pipe nobody reads.
const closeAiChatsOnQuitInjectable = getInjectable({
  id: "close-ai-chats-on-quit",
  instantiate: (di) => ({
    run: () => {
      di.inject(aiChatHostInjectable).closeAll();
      di.inject(aiMcpServerInjectable).close();

      return undefined;
    },
  }),
  injectionToken: onQuitOfBackEndInjectionToken,
});

export default closeAiChatsOnQuitInjectable;
