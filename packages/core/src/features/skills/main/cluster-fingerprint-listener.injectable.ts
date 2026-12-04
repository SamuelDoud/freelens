/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { clusterFingerprintChannel } from "../common/channels";
import skillsServiceInjectable from "./skills-service.injectable";

const clusterFingerprintListenerInjectable = getMessageChannelListenerInjectable({
  id: "skills-cluster-fingerprint",
  channel: clusterFingerprintChannel,
  getHandler: (di) => (message) =>
    di.inject(skillsServiceInjectable).observeCluster(message.clusterId, message.fingerprint),
});

export default clusterFingerprintListenerInjectable;
