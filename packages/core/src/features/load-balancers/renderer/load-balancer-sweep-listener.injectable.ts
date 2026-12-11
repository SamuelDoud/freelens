/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { loadBalancerSweepChannel } from "../common/channels";
import loadBalancerSweepInjectable from "./load-balancer-sweep.injectable";

const loadBalancerSweepListenerInjectable = getMessageChannelListenerInjectable({
  id: "load-balancer-sweep",
  channel: loadBalancerSweepChannel,
  getHandler:
    (di) =>
    ({ clusterId, report }) =>
      di.inject(loadBalancerSweepInjectable).receive(clusterId, report),
});

export default loadBalancerSweepListenerInjectable;
