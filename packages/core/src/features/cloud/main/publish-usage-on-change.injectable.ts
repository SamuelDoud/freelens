/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, reaction } from "mobx";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import cloudUsageInjectable from "./cloud-usage.injectable";

/** The views are told the usage again when the settings change: the limit follows them. */
const publishCloudUsageOnChangeInjectable = getInjectable({
  id: "publish-cloud-usage-on-change",
  instantiate: (di) => ({
    run: () => {
      const usage = di.inject(cloudUsageInjectable);
      const state = di.inject(userPreferencesStateInjectable);

      reaction(
        () => state.cloud,
        () => usage.publish(),
        { equals: compareStructural },
      );
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default publishCloudUsageOnChangeInjectable;
