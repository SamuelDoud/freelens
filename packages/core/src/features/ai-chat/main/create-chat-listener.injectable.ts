/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import shownMultiViewInjectable from "../../skills/main/shown-multiview.injectable";
import { createAiChatChannel } from "../common/channels";
import aiChatHostInjectable from "./chat-host.injectable";
import aiCliDiscoveryInjectable from "./cli-discovery.injectable";
import aiCliHostInjectable from "./cli-host.injectable";

const createAiChatListenerInjectable = getRequestChannelListenerInjectable({
  id: "ai-chat-create-listener",
  channel: createAiChatChannel,
  getHandler: (di) => (request) => {
    const host = di.inject(aiCliHostInjectable)();
    const discovery = di.inject(aiCliDiscoveryInjectable);

    // The CLIs of another host are found when a chat first needs them: connecting then asks for
    // what the host wants, while the user is there to answer.
    if (host.remote && discovery.host !== host.label) {
      void discovery.refresh();
    }

    // A chat opened in a pane of the multiview on screen, or in its Combined view, gets the
    // multiview's skills and clusters.
    return di
      .inject(aiChatHostInjectable)
      .create(
        request,
        di
          .inject(shownMultiViewInjectable)
          .containing((request.fleet ? undefined : request.clusters?.[0]?.id) ?? request.clusterId),
      );
  },
});

export default createAiChatListenerInjectable;
