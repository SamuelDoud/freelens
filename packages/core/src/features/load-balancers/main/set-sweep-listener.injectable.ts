/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { setLoadBalancerSweepChannel } from "../common/channels";
import loadBalancerHealthInjectable from "./load-balancer-health.injectable";

const setLoadBalancerSweepListenerInjectable = getRequestChannelListenerInjectable({
  id: "set-load-balancer-sweep-listener",
  channel: setLoadBalancerSweepChannel,
  getHandler:
    (di) =>
    ({ clusterId, items }) =>
      di.inject(loadBalancerHealthInjectable).setPlan(clusterId, items),
});

export default setLoadBalancerSweepListenerInjectable;
