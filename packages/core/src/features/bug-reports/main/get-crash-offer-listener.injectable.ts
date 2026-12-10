/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getCrashOfferChannel } from "../common/channels";
import { describeCrash } from "../common/report";
import crashStoreInjectable from "./crash-store.injectable";

const getCrashOfferListenerInjectable = getRequestChannelListenerInjectable({
  id: "bug-reports-get-crash-offer-listener",
  channel: getCrashOfferChannel,
  getHandler: (di) => {
    const store = di.inject(crashStoreInjectable);

    return async ({ crashId }) => {
      const crash = await store.get(crashId);

      return crash && { id: crash.id, title: describeCrash(crash) };
    };
  },
});

export default getCrashOfferListenerInjectable;
