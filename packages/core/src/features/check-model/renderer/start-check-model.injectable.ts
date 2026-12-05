/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { reaction } from "mobx";
import { beforeClusterFrameStartsSecondInjectionToken } from "../../../renderer/before-frame-starts/tokens";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { defaultAiChatPreferences } from "../../ai-chat/common/preferences";
import clusterCheckFindingsInjectable from "../../cluster-checks/renderer/findings.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import checkModelInjectable from "./check-model.injectable";
import { minGapMs } from "./check-model-runner";

import type { ClusterCheckFindings } from "../../cluster-checks/renderer/findings.injectable";
import type { CheckModelRunner } from "./check-model-runner";

/** How long after the cluster opens the check model may start, after the checks' own start. */
const startDelayMs = 10_000;
const tickMs = 30_000;
/** The first run after the model is turned on, or the frame opens long after the last digest */
const firstRunDelayMs = 20_000;

/**
 * While the check model is on: the checks run, so that it has findings; it runs on its schedule,
 * and sooner when the findings change materially, no sooner than ten minutes after its last run.
 * After failed runs it waits longer for the next scheduled run and does not run on a change.
 */
export function scheduleCheckModel(
  runner: CheckModelRunner,
  checks: Pick<ClusterCheckFindings, "run" | "findings" | "isLoaded">,
  intervalMs: () => number,
  now: () => number = Date.now,
): () => void {
  const releaseChecks = checks.run("background");
  const lastDigest = runner.state.get().digests[0]?.at;
  let dirty = true;

  runner.setStatus({
    state: "waiting",
    message: undefined,
    lastRunAt: lastDigest,
    nextRunAt: Math.max(now() + firstRunDelayMs, lastDigest ? lastDigest + intervalMs() : 0),
  });

  const stopWatching = reaction(
    () => checks.findings.get(),
    () => {
      dirty = true;
    },
  );
  const tick = () => {
    if (runner.isRunning || !checks.isLoaded.get()) {
      return;
    }

    if (runner.themes.get().length === 0 && checks.findings.get().length > 0) {
      void runner.showThemes();
    }

    const status = runner.status.get();
    const time = now();

    if (time >= (status.nextRunAt ?? 0)) {
      dirty = false;
      void runner.run("schedule");
    } else if (dirty && !runner.state.get().failures && time - (status.lastRunAt ?? 0) >= minGapMs) {
      dirty = false;

      void runner.findingsChangedMaterially().then((changed) => {
        if (changed && !runner.isRunning) void runner.run("change");
      });
    }
  };
  const timer = setInterval(tick, tickMs);

  return () => {
    clearInterval(timer);
    stopWatching();
    releaseChecks();
    runner.setStatus({ state: "off", message: undefined, nextRunAt: undefined });
  };
}

const startCheckModelInjectable = getInjectable({
  id: "start-check-model",
  instantiate: (di) => ({
    run: () => {
      const clusterId = di.inject(hostedClusterIdInjectable);

      if (!clusterId) {
        return;
      }

      const preferences = di.inject(userPreferencesStateInjectable);
      const settings = () => (preferences.aiChat ?? defaultAiChatPreferences).checkModel;

      setTimeout(() => {
        const runner = di.inject(checkModelInjectable);
        const checks = di.inject(clusterCheckFindingsInjectable);
        let stop: (() => void) | undefined;

        reaction(
          () => settings().clusters[clusterId] === true,
          (on) => {
            if (on && !stop) {
              stop = scheduleCheckModel(runner, checks, () => settings().intervalMinutes * 60_000);
            } else if (!on && stop) {
              stop();
              stop = undefined;
            }
          },
          { fireImmediately: true },
        );
      }, startDelayMs);
    },
  }),
  injectionToken: beforeClusterFrameStartsSecondInjectionToken,
});

export default startCheckModelInjectable;
