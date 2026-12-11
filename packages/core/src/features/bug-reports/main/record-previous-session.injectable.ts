/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { join } from "node:path";
import { afterApplicationIsLoadedInjectionToken } from "@freelensapp/application";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForLogsInjectable from "../../../common/app-paths/directory-for-logs.injectable";
import crashStoreInjectable from "./crash-store.injectable";
import { linesOfPreviousSession, readLastLines } from "./log-tail";
import recordCrashInjectable from "./record-crash.injectable";
import sessionMarkerInjectable from "./session-marker.injectable";

/** A crash is recorded once its process is found gone, at most this long after its dump */
const childDumpMarginMs = 10_000;

/** A previous session that did not quit is recorded as a crash, with the end of its log. */
const recordPreviousSessionInjectable = getInjectable({
  id: "bug-reports-record-previous-session",
  instantiate: (di) => ({
    run: async () => {
      const previous = await di.inject(sessionMarkerInjectable).previous;

      if (!previous) {
        return;
      }

      // A dump older than the last crash recorded, and a little after it, is that crash's own
      const lastCrashAt = await di.inject(crashStoreInjectable).lastRecordedAt();
      const native = await previous.crashedSince(lastCrashAt === undefined ? 0 : lastCrashAt + childDumpMarginMs);
      const logs = di.inject(directoryForLogsInjectable);
      let log = linesOfPreviousSession(await readLastLines(join(logs, "lens.log"), 400));

      // The log rotated as this session started
      if (log.length === 0) {
        log = await readLastLines(join(logs, "lens1.log"), 200);
      }

      await di.inject(recordCrashInjectable)({
        process: "app",
        reason: native ? "crashed" : "unknown",
        exitCode: null,
        native,
        log: log.slice(-200),
      });
    },
  }),
  injectionToken: afterApplicationIsLoadedInjectionToken,
});

export default recordPreviousSessionInjectable;
