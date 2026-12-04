/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import changeSettingsInjectable from "./change-settings.injectable";
import { isPruneDue } from "./cluster-records";

/** How long after the cluster opens the pruning runs, so as not to compete with the first view. */
const startDelayMs = 60_000;

/**
 * Deletes the cluster's records older than its retention. Any Freelens client of the cluster does
 * it, at most once a day each, so the records go even when nobody runs a job for it.
 */
const pruneClusterRecordsInjectable = getInjectable({
  id: "prune-cluster-change-records",
  instantiate: (di) => ({
    run: () => {
      if (!di.inject(hostedClusterIdInjectable)) {
        return;
      }

      const settings = di.inject(changeSettingsInjectable);
      const logger = di.inject(loggerInjectionToken);

      setTimeout(() => {
        void (async () => {
          await settings.refresh();

          if (!settings.recordsInCluster() || !isPruneDue(settings.local().lastPrunedAt, Date.now())) {
            return;
          }

          settings.update({ lastPrunedAt: Date.now() });

          const deleted = await settings.records.prune(settings.shared().retentionDays, Date.now());

          logger.info(`[CHANGE-RECORDS]: pruned ${deleted} change records older than the retention`);
        })().catch((error) => logger.warn("[CHANGE-RECORDS]: could not prune the change records", String(error)));
      }, startDelayMs);
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default pruneClusterRecordsInjectable;
