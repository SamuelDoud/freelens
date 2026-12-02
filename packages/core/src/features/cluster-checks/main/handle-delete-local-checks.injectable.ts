/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { deleteLocalCheckChannel } from "../common/local-checks-channels";
import localChecksHandlersInjectable from "./local-checks-handlers.injectable";

const handleDeleteLocalChecksInjectable = getRequestChannelListenerInjectable({
  id: "handle-delete-local-checks",
  channel: deleteLocalCheckChannel,
  getHandler: (di) => di.inject(localChecksHandlersInjectable).delete,
});

export default handleDeleteLocalChecksInjectable;
