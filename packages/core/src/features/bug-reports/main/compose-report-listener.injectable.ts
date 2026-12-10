/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import { buildReport, byteLength } from "../common/build-report";
import { composeReportChannel } from "../common/channels";
import composedReportsInjectable from "./composed-reports.injectable";
import gatherReportInputsInjectable from "./gather-report-inputs.injectable";
import reportsEndpointInjectable from "./reports-endpoint.injectable";

const composeReportListenerInjectable = getRequestChannelListenerInjectable({
  id: "bug-reports-compose-listener",
  channel: composeReportChannel,
  getHandler: (di) => {
    const gather = di.inject(gatherReportInputsInjectable);
    const composed = di.inject(composedReportsInjectable);

    return async (options) => {
      const { text, counts } = buildReport(await gather(options.crashId), options);
      const id = randomUUID();

      composed.add(id, { text, crashId: options.includeCrash ? options.crashId : undefined });

      return { id, text, bytes: byteLength(text), counts, endpoint: `${di.inject(reportsEndpointInjectable)}/api` };
    };
  },
});

export default composeReportListenerInjectable;
