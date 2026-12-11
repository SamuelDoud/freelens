/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { crashRecordedChannel } from "../common/channels";
import crashStoreInjectable from "./crash-store.injectable";

import type { CrashInput } from "./crash-store";

export type RecordCrash = (input: CrashInput) => Promise<void>;

/**
 * Keeps a summary of a crash on this machine and, unless the user turned the offers off, has the
 * window offer to send a report. The window asks for the offers, so one made while the window
 * itself is gone is made when it is back.
 */
const recordCrashInjectable = getInjectable({
  id: "bug-reports-record-crash",
  instantiate: (di): RecordCrash => {
    const store = di.inject(crashStoreInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);
    const send = di.inject(sendMessageToChannelInjectionToken);
    const logger = di.inject(loggerInjectionToken);

    return async (input) => {
      try {
        const { crash, isNew } = await store.record(input);

        if (!isNew) {
          return;
        }
        if (!preferences.offerCrashReports) {
          await store.setStatus(crash.id, "dismissed");

          return;
        }
        send(crashRecordedChannel);
      } catch (error) {
        logger.warn(`[BUG-REPORTS]: could not record a crash: ${error}`);
      }
    };
  },
});

export default recordCrashInjectable;
