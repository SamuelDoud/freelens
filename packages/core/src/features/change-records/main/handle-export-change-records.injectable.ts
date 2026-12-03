/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { exportChangeRecordsChannel } from "../common/channels";
import changeLogHandlersInjectable from "./change-log-handlers.injectable";

const handleExportChangeRecordsInjectable = getRequestChannelListenerInjectable({
  id: "handle-export-change-records",
  channel: exportChangeRecordsChannel,
  getHandler: (di) => di.inject(changeLogHandlersInjectable).export,
});

export default handleExportChangeRecordsInjectable;
