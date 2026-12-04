/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, reaction } from "mobx";
import aiCliDiscoveryInjectable from "../../ai-chat/main/cli-discovery.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import aiSpendMeterInjectable from "./spend-meter.injectable";

/** The views are told the spending again when the settings or the sources change. */
const publishAiSpendingOnChangeInjectable = getInjectable({
  id: "publish-ai-spending-on-change",
  instantiate: (di) => ({
    run: () => {
      const meter = di.inject(aiSpendMeterInjectable);
      const state = di.inject(userPreferencesStateInjectable);

      di.inject(aiCliDiscoveryInjectable).onChange(() => meter.publish());
      reaction(
        () => [state.aiChat?.spending, state.aiChat?.openAiEndpoint, state.aiChat?.openAiLabel],
        () => meter.publish(),
        { equals: compareStructural },
      );
      void meter.ready().then(() => meter.publish());
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default publishAiSpendingOnChangeInjectable;
