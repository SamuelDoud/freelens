/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { topBarItemOnRightSideInjectionToken } from "../../../../renderer/components/layout/top-bar/top-bar-items/top-bar-item-injection-token";
import runningAiChatsInjectable from "../running-chats.injectable";
import { StopAllAgentsButton } from "./stop-all-agents-button";

const stopAllAgentsTopBarItemInjectable = getInjectable({
  id: "ai-stop-all-agents-top-bar-item",
  instantiate: (di) => {
    const running = di.inject(runningAiChatsInjectable);

    return {
      id: "ai-stop-all-agents",
      isShown: computed(() => running.count.get() > 0),
      orderNumber: 4,
      Component: StopAllAgentsButton,
    };
  },
  injectionToken: topBarItemOnRightSideInjectionToken,
});

export default stopAllAgentsTopBarItemInjectable;
