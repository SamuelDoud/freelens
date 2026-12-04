/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { verifyChangeRecordsChannel } from "../common/channels";
import changeLogHandlersInjectable from "./change-log-handlers.injectable";

const handleVerifyChangeRecordsInjectable = getRequestChannelListenerInjectable({
  id: "handle-verify-change-records",
  channel: verifyChangeRecordsChannel,
  getHandler: (di) => di.inject(changeLogHandlersInjectable).verify,
});

export default handleVerifyChangeRecordsInjectable;
