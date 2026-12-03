/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { appendChangeRecordChannel } from "../common/channels";
import changeLogHandlersInjectable from "./change-log-handlers.injectable";

const handleAppendChangeRecordsInjectable = getRequestChannelListenerInjectable({
  id: "handle-append-change-records",
  channel: appendChangeRecordChannel,
  getHandler: (di) => di.inject(changeLogHandlersInjectable).append,
});

export default handleAppendChangeRecordsInjectable;
