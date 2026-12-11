/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getLoadBalancerCloudHealthChannel } from "../common/channels";
import loadBalancerHealthInjectable from "./load-balancer-health.injectable";

const getLoadBalancerCloudHealthListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-load-balancer-cloud-health-listener",
  channel: getLoadBalancerCloudHealthChannel,
  getHandler:
    (di) =>
    ({ clusterId, refs, fresh }) =>
      di.inject(loadBalancerHealthInjectable).health(clusterId, refs, fresh),
});

export default getLoadBalancerCloudHealthListenerInjectable;
