/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { hostname } from "node:os";
import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getChangeHostChannel } from "../common/channels";

const handleGetChangeHostInjectable = getRequestChannelListenerInjectable({
  id: "handle-get-change-host",
  channel: getChangeHostChannel,
  getHandler: () => async () => hostname(),
});

export default handleGetChangeHostInjectable;
