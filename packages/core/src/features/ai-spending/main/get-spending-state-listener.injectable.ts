/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { getAiSpendingStateChannel } from "../common/state";
import aiSpendMeterInjectable from "./spend-meter.injectable";

const getAiSpendingStateListenerInjectable = getRequestChannelListenerInjectable({
  id: "get-ai-spending-state-listener",
  channel: getAiSpendingStateChannel,
  getHandler: (di) => async () => {
    const meter = di.inject(aiSpendMeterInjectable);

    await meter.ready();

    return meter.state();
  },
});

export default getAiSpendingStateListenerInjectable;
