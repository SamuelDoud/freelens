/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { defaultChangeRecordsPreferences } from "../common/preferences";
import { ClusterRecords, readSharedSettings } from "./cluster-records";
import changeKubeAccessInjectable from "./kube-access.injectable";

import type { ClusterChangeSettings } from "../common/preferences";
import type { SharedChangeSettings } from "./cluster-records";

export interface ChangeSettings {
  readonly records: ClusterRecords;
  /** Whether the cluster has the ChangeRecord kind; undefined until it was asked. */
  readonly installed: () => boolean | undefined;
  readonly shared: () => SharedChangeSettings;
  /** This computer's settings for the cluster. */
  readonly local: () => ClusterChangeSettings;
  readonly update: (changes: Partial<ClusterChangeSettings>) => void;
  /** Whether a change is recorded in the cluster now: installed, and not turned off. */
  readonly recordsInCluster: () => boolean;
  readonly clusterScopedNamespace: () => string;
  /** Asks the cluster again whether the bundle is installed, and for its shared settings. */
  readonly refresh: () => Promise<void>;
}

const changeSettingsInjectable = getInjectable({
  id: "change-settings",
  instantiate: (di): ChangeSettings => {
    const preferences = di.inject(userPreferencesStateInjectable);
    const clusterId = di.inject(hostedClusterIdInjectable) ?? "";
    const records = new ClusterRecords(di.inject(changeKubeAccessInjectable));
    const installed = observable.box<boolean | undefined>(undefined);
    const shared = observable.box<SharedChangeSettings>(readSharedSettings(undefined), { deep: false });
    let refreshing: Promise<void> | undefined;

    const local = () => (preferences.changeRecords ?? defaultChangeRecordsPreferences).clusters[clusterId] ?? {};

    const refresh = () => {
      refreshing ??= (async () => {
        const [isInstalled, sharedSettings] = await Promise.all([records.isInstalled(), records.sharedSettings()]);

        runInAction(() => {
          installed.set(isInstalled);
          shared.set(sharedSettings);
        });
      })().finally(() => {
        refreshing = undefined;
      });

      return refreshing;
    };

    void refresh();

    return {
      records,
      installed: () => installed.get(),
      shared: () => shared.get(),
      local,
      update: (changes) =>
        runInAction(() => {
          const current = preferences.changeRecords ?? defaultChangeRecordsPreferences;

          preferences.changeRecords = {
            clusters: { ...current.clusters, [clusterId]: { ...(current.clusters[clusterId] ?? {}), ...changes } },
          };
        }),
      recordsInCluster: () => installed.get() === true && local().recordInCluster !== false,
      clusterScopedNamespace: () => local().clusterScopedNamespace ?? shared.get().clusterScopedNamespace,
      refresh,
    };
  },
});

export default changeSettingsInjectable;
