/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getMessageChannelListenerInjectable } from "@freelensapp/messaging";
import { dismissCrashChannel } from "../common/channels";
import crashStoreInjectable from "./crash-store.injectable";

const dismissCrashListenerInjectable = getMessageChannelListenerInjectable({
  id: "bug-reports-dismiss-crash",
  channel: dismissCrashChannel,
  getHandler: (di) => {
    const store = di.inject(crashStoreInjectable);

    return ({ crashId }) => {
      void store.setStatus(crashId, "dismissed");
    };
  },
});

export default dismissCrashListenerInjectable;
