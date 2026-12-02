/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { listLocalChecksChannel } from "../common/local-checks-channels";
import localChecksHandlersInjectable from "./local-checks-handlers.injectable";

const handleListLocalChecksInjectable = getRequestChannelListenerInjectable({
  id: "handle-list-local-checks",
  channel: listLocalChecksChannel,
  getHandler: (di) => di.inject(localChecksHandlersInjectable).list,
});

export default handleListLocalChecksInjectable;
