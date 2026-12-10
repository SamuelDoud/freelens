/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getRequestChannelListenerInjectable } from "@freelensapp/messaging";
import proxyFetchInjectable from "../../../main/fetch/proxy-fetch.injectable";
import { buildVersionInitializable } from "../../vars/build-version/common/token";
import { sendReportChannel } from "../common/channels";
import composedReportsInjectable from "./composed-reports.injectable";
import crashStoreInjectable from "./crash-store.injectable";
import { solveProofOfWork } from "./proof-of-work";
import reportsEndpointInjectable from "./reports-endpoint.injectable";
import { sendReport } from "./send-report";

import type { SendResponse } from "./send-report";

/** At most one report this often, so a stuck button or a loop cannot flood the receiver */
export const minimumSecondsBetweenSends = 30;
const timeoutMs = 20_000;

const sendReportListenerInjectable = getRequestChannelListenerInjectable({
  id: "bug-reports-send-listener",
  channel: sendReportChannel,
  getHandler: (di) => {
    const composed = di.inject(composedReportsInjectable);
    const store = di.inject(crashStoreInjectable);
    const proxyFetch = di.inject(proxyFetchInjectable);
    const logger = di.inject(loggerInjectionToken);
    const userAgent = `Freelens/${di.inject(buildVersionInitializable.stateToken)}`;
    let lastSentAt = 0;

    return async ({ id }) => {
      const body = composed.get(id);

      if (!body) {
        return { ok: false, error: "This report is no longer ready to send: review it again." };
      }

      const wait = Math.ceil(minimumSecondsBetweenSends - (Date.now() - lastSentAt) / 1000);

      if (wait > 0) {
        return { ok: false, error: `A report was just sent. Try again in ${wait} s.`, retryAfterSeconds: wait };
      }

      let endpoint: string;

      try {
        endpoint = di.inject(reportsEndpointInjectable);
      } catch (error) {
        return { ok: false, error: String(error instanceof Error ? error.message : error) };
      }

      const result = await sendReport(endpoint, body.text, {
        userAgent,
        solve: solveProofOfWork,
        fetch: async (url, init) =>
          (await proxyFetch(url, {
            ...init,
            signal: AbortSignal.timeout(timeoutMs),
          } as Parameters<typeof proxyFetch>[1])) as unknown as SendResponse,
      });

      if (result.ok) {
        lastSentAt = Date.now();
        logger.info(`[BUG-REPORTS]: sent report ${result.reference}`);

        if (body.crashId) {
          await store.setStatus(body.crashId, "sent");
        }
      } else {
        logger.warn(`[BUG-REPORTS]: report not sent: ${result.error}`);
      }

      return result;
    };
  },
});

export default sendReportListenerInjectable;
