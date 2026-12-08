/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getCloudUpgradeInsightsChannel } from "../common/state";
import clusterCloudsInjectable from "./cluster-clouds.injectable";

const getCloudUpgradeInsightsListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-cloud-upgrade-insights-listener",
  channel: getCloudUpgradeInsightsChannel,
  getHandler:
    (di) =>
    ({ clusterId, targetVersion }) =>
      di.inject(clusterCloudsInjectable).upgradeInsights(clusterId, targetVersion),
});

export default getCloudUpgradeInsightsListenerInjectable;
