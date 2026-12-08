/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { readCloudPreferences } from "../common/preferences";
import { CloudGate } from "./cloud-gate";
import cloudUsageInjectable from "./cloud-usage.injectable";

const cloudGateInjectable = getInjectable({
  id: "cloud-gate",
  instantiate: (di) => {
    const state = di.inject(userPreferencesStateInjectable);
    const getClusterById = di.inject(getClusterByIdInjectable);

    return new CloudGate({
      preferences: () => readCloudPreferences(state.cloud),
      clusterSwitchedOff: (clusterId) => getClusterById(clusterId)?.preferences.cloud?.off === true,
      usage: di.inject(cloudUsageInjectable),
      now: () => Date.now(),
    });
  },
});

export default cloudGateInjectable;
