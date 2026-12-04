/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { aiSpendingStateChannel } from "../common/state";
import aiSpendingMirrorInjectable from "./spending-mirror.injectable";

const aiSpendingStateListenerInjectable = getMessageChannelListenerInjectable({
  id: "ai-spending-state",
  channel: aiSpendingStateChannel,
  getHandler: (di) => (state) => di.inject(aiSpendingMirrorInjectable).set(state),
});

export default aiSpendingStateListenerInjectable;
