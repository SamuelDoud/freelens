/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { DockTab } from "../../../renderer/components/dock/dock-tab";
import { chatIdOfTab } from "./ai-chat-dock-tab";
import aiChatMirrorInjectable from "./chat-mirror.injectable";

import type { DockTab as DockTabModel } from "../../../renderer/components/dock/dock/store";
import type { AiChatMirror } from "./chat-mirror.injectable";

interface Dependencies {
  mirror: AiChatMirror;
}

interface AiChatDockTabProps {
  value: DockTabModel;
}

/** A chat's dock tab: renamed by double-click, which names the chat, whose name the tab follows. */
const NonInjectedAiChatDockTab = ({ value, mirror }: AiChatDockTabProps & Dependencies) => (
  <DockTab
    value={value}
    icon="smart_toy"
    onRename={(title) => {
      const chatId = chatIdOfTab(value.id);

      if (chatId) {
        void mirror.command({ type: "rename", chatId, title });
      }
    }}
  />
);

export const AiChatDockTab = withInjectables<Dependencies, AiChatDockTabProps>(NonInjectedAiChatDockTab, {
  getProps: (di, props) => ({ ...props, mirror: di.inject(aiChatMirrorInjectable) }),
});
