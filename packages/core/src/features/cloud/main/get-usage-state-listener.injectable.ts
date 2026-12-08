/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getCloudUsageStateChannel } from "../common/state";
import cloudUsageInjectable from "./cloud-usage.injectable";

const getCloudUsageStateListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-cloud-usage-state-listener",
  channel: getCloudUsageStateChannel,
  getHandler: (di) => async () => {
    const usage = di.inject(cloudUsageInjectable);

    await usage.ready();

    return usage.state();
  },
});

export default getCloudUsageStateListenerInjectable;
