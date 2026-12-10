/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { takeCrashOffersChannel } from "../common/channels";
import { describeCrash } from "../common/report";
import crashStoreInjectable from "./crash-store.injectable";

const takeCrashOffersListenerInjectable = getRequestChannelListenerInjectable({
  id: "bug-reports-take-crash-offers-listener",
  channel: takeCrashOffersChannel,
  getHandler: (di) => {
    const store = di.inject(crashStoreInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);

    return async () => {
      if (!preferences.offerCrashReports) {
        return [];
      }

      return (await store.takeNew()).map((crash) => ({ id: crash.id, title: describeCrash(crash) }));
    };
  },
});

export default takeCrashOffersListenerInjectable;
