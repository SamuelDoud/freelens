/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sendMessageToChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, reaction } from "mobx";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { checkSeverities } from "../common/finding";
import { defaultClusterChecksPreferences } from "../common/preferences";
import { clusterCheckSummaryChannel } from "../common/summary-channel";
import clusterCheckFindingsInjectable from "./findings.injectable";

import type { CheckSeverity } from "../common/finding";

/** How long after the cluster opens the checks start, so as not to compete with the first view. */
const startDelayMs = 5_000;

/**
 * Runs the checks in the background while the cluster is open, when the user lets them, and tells
 * the main frame what they find, for the catalog.
 */
const startBackgroundChecksInjectable = getInjectable({
  id: "start-background-cluster-checks",
  instantiate: (di) => ({
    run: () => {
      const clusterId = di.inject(hostedClusterIdInjectable);

      if (!clusterId) {
        return;
      }

      const checks = di.inject(clusterCheckFindingsInjectable);
      const preferences = di.inject(userPreferencesStateInjectable);
      const send = di.inject(sendMessageToChannelInjectionToken);
      let stop: (() => void) | undefined;

      setTimeout(() => {
        reaction(
          () => (preferences.clusterChecks ?? defaultClusterChecksPreferences).background,
          (background) => {
            if (background && !stop) {
              stop = checks.run("background");
            } else if (!background && stop) {
              stop();
              stop = undefined;
            }
          },
          { fireImmediately: true },
        );
      }, startDelayMs);

      reaction(
        () =>
          checks.isLoaded.get()
            ? (Object.fromEntries(
                checkSeverities.map((severity) => [
                  severity,
                  checks.findings.get().filter((finding) => finding.severity === severity).length,
                ]),
              ) as Record<CheckSeverity, number>)
            : undefined,
        (counts) => counts && send(clusterCheckSummaryChannel, { clusterId, counts, at: Date.now() }),
        { equals: compareStructural },
      );
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default startBackgroundChecksInjectable;
