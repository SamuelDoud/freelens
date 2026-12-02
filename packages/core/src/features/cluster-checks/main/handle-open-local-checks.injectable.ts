/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { openLocalChecksFolderChannel } from "../common/local-checks-channels";
import localChecksHandlersInjectable from "./local-checks-handlers.injectable";

const handleOpenLocalChecksInjectable = getRequestChannelListenerInjectable({
  id: "handle-open-local-checks",
  channel: openLocalChecksFolderChannel,
  getHandler: (di) => di.inject(localChecksHandlersInjectable).open,
});

export default handleOpenLocalChecksInjectable;
