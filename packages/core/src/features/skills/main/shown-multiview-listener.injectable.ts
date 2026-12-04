/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { shownMultiViewChannel } from "../common/channels";
import shownMultiViewInjectable from "./shown-multiview.injectable";

const shownMultiViewListenerInjectable = getMessageChannelListenerInjectable({
  id: "skills-shown-multiview",
  channel: shownMultiViewChannel,
  getHandler: (di) => (message) => di.inject(shownMultiViewInjectable).set(message?.id),
});

export default shownMultiViewListenerInjectable;
