/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { cloudUsageStateChannel } from "../common/state";
import cloudUsageMirrorInjectable from "./cloud-usage-mirror.injectable";

const cloudUsageStateListenerInjectable = getMessageChannelListenerInjectable({
  id: "cloud-usage-state",
  channel: cloudUsageStateChannel,
  getHandler: (di) => (state) => di.inject(cloudUsageMirrorInjectable).set(state),
});

export default cloudUsageStateListenerInjectable;
