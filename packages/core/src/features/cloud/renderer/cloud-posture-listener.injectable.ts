/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { cloudPostureChannel } from "../common/state";
import cloudPostureInjectable from "./cloud-posture.injectable";

const cloudPostureListenerInjectable = getMessageChannelListenerInjectable({
  id: "cloud-posture",
  channel: cloudPostureChannel,
  getHandler:
    (di) =>
    ({ clusterId, posture }) =>
      di.inject(cloudPostureInjectable).receive(clusterId, posture),
});

export default cloudPostureListenerInjectable;
