/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { action, observable } from "mobx";
import { getAiRunningChatsChannel } from "../common/channels";

/** How many agent turns run in all chats, as the main process last said. */
export interface RunningAiChats {
  readonly count: { get: () => number };
  readonly set: (count: number) => void;
}

const runningAiChatsInjectable = getInjectable({
  id: "ai-running-chats",
  instantiate: (di): RunningAiChats => {
    const count = observable.box(0);
    const set = action((value: number) => count.set(value));

    // A window that opens while turns run does not wait for the next change.
    void di
      .inject(requestFromChannelInjectionToken)(getAiRunningChatsChannel)
      .then(set, () => {});

    return { count, set };
  },
});

export default runningAiChatsInjectable;
