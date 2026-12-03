/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { listChangeRecordsChannel } from "../common/channels";
import changeLogHandlersInjectable from "./change-log-handlers.injectable";

const handleListChangeRecordsInjectable = getRequestChannelListenerInjectable({
  id: "handle-list-change-records",
  channel: listChangeRecordsChannel,
  getHandler: (di) => di.inject(changeLogHandlersInjectable).list,
});

export default handleListChangeRecordsInjectable;
