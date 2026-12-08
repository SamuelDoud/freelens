/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { onQuitOfBackEndInjectionToken } from "../../../main/start-main-application/runnable-tokens/phases";
import cloudUsageInjectable from "./cloud-usage.injectable";
import clusterCloudsInjectable from "./cluster-clouds.injectable";

/** The month's inventory is written before Freelens quits, and every cloud credential held is let go. */
const saveCloudUsageOnQuitInjectable = getInjectable({
  id: "save-cloud-usage-on-quit",
  instantiate: (di) => ({
    run: () => {
      di.inject(clusterCloudsInjectable).dropAll();
      void di.inject(cloudUsageInjectable).save();
    },
  }),
  injectionToken: onQuitOfBackEndInjectionToken,
});

export default saveCloudUsageOnQuitInjectable;
