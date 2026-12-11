/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { defaultClusterChecksPreferences } from "../../cluster-checks/common/preferences";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { readGpuIdleSettings } from "../common/view";
import gpuInventoryInjectable from "./gpu-inventory.injectable";
import { gpuIdleSettingsOf } from "./gpu-signals.injectable";
import styles from "./gpus.module.scss";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { GpuIdleSettings } from "../common/view";
import type { GpuInventory } from "./gpu-inventory.injectable";

interface Dependencies {
  readonly preferences: UserPreferencesState;
  readonly inventory: GpuInventory;
}

/** When the idle-GPU check counts a GPU as idle, among the Checks page's settings, on a cluster with GPUs. */
const NonInjectedGpuIdleSettingsField = observer(({ preferences, inventory }: Dependencies) => {
  if (!inventory.hasGpus.get()) return null;

  const settings = gpuIdleSettingsOf(preferences);
  const update = (changes: Partial<GpuIdleSettings>) =>
    runInAction(() => {
      const current = preferences.clusterChecks ?? defaultClusterChecksPreferences;

      preferences.clusterChecks = { ...current, gpuIdle: readGpuIdleSettings({ ...settings, ...changes }) };
    });

  return (
    <span className={styles.muted} data-testid="checks-gpu-idle-settings">
      {"A GPU is idle under "}
      <input
        type="number"
        min={0}
        max={100}
        className={styles.numberInput}
        defaultValue={settings.thresholdPercent}
        onBlur={(event) => update({ thresholdPercent: Number(event.target.value) })}
        aria-label="Idle threshold in percent"
        data-testid="checks-gpu-idle-threshold"
      />
      {" % for "}
      <input
        type="number"
        min={5}
        max={1440}
        className={styles.numberInput}
        defaultValue={settings.windowMinutes}
        onBlur={(event) => update({ windowMinutes: Number(event.target.value) })}
        aria-label="Idle window in minutes"
        data-testid="checks-gpu-idle-window"
      />
      {" min"}
    </span>
  );
});

export const GpuIdleSettingsField = withInjectables<Dependencies>(NonInjectedGpuIdleSettingsField, {
  getProps: (di, props) => ({
    ...props,
    preferences: di.inject(userPreferencesStateInjectable),
    inventory: di.inject(gpuInventoryInjectable),
  }),
});
