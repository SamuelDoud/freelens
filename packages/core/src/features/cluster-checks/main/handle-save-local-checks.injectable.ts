/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { saveLocalCheckChannel } from "../common/local-checks-channels";
import localChecksHandlersInjectable from "./local-checks-handlers.injectable";

const handleSaveLocalChecksInjectable = getRequestChannelListenerInjectable({
  id: "handle-save-local-checks",
  channel: saveLocalCheckChannel,
  getHandler: (di) => di.inject(localChecksHandlersInjectable).save,
});

export default handleSaveLocalChecksInjectable;
