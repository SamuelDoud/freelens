/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, observable, reaction, runInAction } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { defaultClusterChecksPreferences } from "../../cluster-checks/common/preferences";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { gpuSignalsChannel } from "../common/channels";
import { readGpuIdleSettings } from "../common/view";
import gpuInventoryInjectable from "./gpu-inventory.injectable";

import type { GpuIdleSettings, GpuSignals } from "../common/view";

/** Main answers from its own copy for five minutes: asking more often costs nothing but finds nothing new. */
export const gpuSignalsIntervalMs = 5 * 60_000;

export interface GpuSignalsMirror {
  /** The GPU signals while the checks watch them; undefined on a cluster without GPUs, or before they are read. */
  readonly report: () => GpuSignals | undefined;
  /** Reads them now and every five minutes while the cluster has GPUs, until the returned function is called. */
  readonly watch: () => () => void;
}

/** The idle threshold and window the user set where the other check settings are. */
export const gpuIdleSettingsOf = (preferences: { clusterChecks?: { gpuIdle?: unknown } }): GpuIdleSettings =>
  readGpuIdleSettings((preferences.clusterChecks ?? defaultClusterChecksPreferences).gpuIdle);

/** What the checks that need GPU metrics read: nothing at all is asked on a cluster without GPU nodes. */
const gpuSignalsInjectable = getInjectable({
  id: "gpu-signals",
  instantiate: (di): GpuSignalsMirror => {
    const clusterId = di.inject(hostedClusterIdInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const inventory = di.inject(gpuInventoryInjectable);
    const preferences = di.inject(userPreferencesStateInjectable);
    const current = observable.box<GpuSignals | undefined>(undefined, { deep: false });
    let watchers = 0;
    let stop: (() => void) | undefined;

    const start = () => {
      let timer: ReturnType<typeof setInterval> | undefined;

      const ask = (idle: GpuIdleSettings) => {
        if (!clusterId) return;

        void requestFromChannel(gpuSignalsChannel, { clusterId, idle })
          .then((signals) => watchers > 0 && runInAction(() => current.set(signals)))
          .catch(() => {});
      };

      const stopReaction = reaction(
        () => (inventory.hasGpus.get() ? gpuIdleSettingsOf(preferences) : undefined),
        (idle) => {
          clearInterval(timer);
          timer = undefined;

          if (!idle) {
            runInAction(() => current.set(undefined));

            return;
          }

          ask(idle);
          timer = setInterval(() => ask(idle), gpuSignalsIntervalMs);
        },
        { fireImmediately: true, equals: compareStructural },
      );

      return () => {
        stopReaction();
        clearInterval(timer);
      };
    };

    return {
      report: () => current.get(),
      watch: () => {
        watchers += 1;

        if (watchers === 1) stop = start();

        return () => {
          watchers = Math.max(0, watchers - 1);

          if (watchers === 0) {
            stop?.();
            stop = undefined;
          }
        };
      },
    };
  },
});

export default gpuSignalsInjectable;
