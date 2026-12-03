/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import changeIdentityInjectable from "./change-identity.injectable";
import changeSettingsInjectable from "./change-settings.injectable";
import { recordNamespaceOf } from "./cluster-records";
import localChangeLogInjectable from "./local-change-log.injectable";

import type { ChangeRecorder } from "./change-pipeline";

/**
 * Keeps a change's record: always in the local log, and for a change that was made, as an Event on
 * the object and, when the cluster records changes, as a ChangeRecord next to it. Writing to the
 * cluster is best effort: a user who may not create Events still gets the local record.
 */
const recordChangeInjectable = getInjectable({
  id: "record-change",
  instantiate: (di): ChangeRecorder => {
    const localLog = di.inject(localChangeLogInjectable);
    const settings = di.inject(changeSettingsInjectable);
    const identity = di.inject(changeIdentityInjectable);
    const logger = di.inject(loggerInjectionToken);

    return async (record, { wrote }) => {
      await localLog.append(record).catch((error) => logger.warn("[CHANGE-RECORDS]: could not log a change", error));

      if (!wrote || record.outcome.result !== "succeeded") {
        return;
      }

      const namespace = recordNamespaceOf(record, settings.clusterScopedNamespace());
      const host = await identity.host();

      await settings.records
        .writeEvent(record, namespace, `${host}`)
        .catch((error) => logger.info("[CHANGE-RECORDS]: could not create the Event of a change", String(error)));

      if (settings.recordsInCluster()) {
        await settings.records
          .writeRecord(record, namespace)
          .catch((error) => logger.warn("[CHANGE-RECORDS]: could not record a change in the cluster", String(error)));
      }
    };
  },
});

export default recordChangeInjectable;
