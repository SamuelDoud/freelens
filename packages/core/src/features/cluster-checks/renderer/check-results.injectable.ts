/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable, runInAction } from "mobx";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { findingKey } from "../common/finding";
import { defaultClusterChecksPreferences } from "../common/preferences";

import type { IComputedValue, IObservableValue } from "mobx";

import type { CheckRunStats } from "../common/all-checks";
import type { Finding } from "../common/finding";

export interface CheckResults {
  readonly findings: readonly Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
  /** Whether the checks run: the findings are current. */
  readonly running: boolean;
}

export interface CheckResultsState {
  /** What the runner found last, cleared findings included. */
  readonly results: IObservableValue<CheckResults>;
  /** The findings the user has not cleared: what the sidebar, the lists, the details and the page show. */
  readonly visible: IComputedValue<readonly Finding[]>;
  /** The findings the user cleared that the checks still find. */
  readonly cleared: IComputedValue<readonly Finding[]>;
  /** The visible findings of each object, by its uid. */
  readonly findingsByUid: IComputedValue<ReadonlyMap<string, readonly Finding[]>>;
  /** Clears findings: they show again only when they change, such as a container killed once more. */
  readonly clear: (findings: readonly Finding[]) => void;
  readonly restore: (findings: readonly Finding[]) => void;
}

/**
 * What the checks found last, written by the runner. Depends on nothing but the preferences, so that
 * the lists, the details and the sidebar read the findings without starting, or even knowing, the runner.
 */
const checkResultsInjectable = getInjectable({
  id: "cluster-check-results",
  instantiate: (di): CheckResultsState => {
    const preferences = di.inject(userPreferencesStateInjectable);
    const results = observable.box<CheckResults>({ findings: [], stats: new Map(), running: false }, { deep: false });
    const clearedKeys = computed(() => (preferences.clusterChecks ?? defaultClusterChecksPreferences).cleared);
    const visible = computed(() =>
      results.get().findings.filter((finding) => !(findingKey(finding) in clearedKeys.get())),
    );
    const cleared = computed(() =>
      results.get().findings.filter((finding) => findingKey(finding) in clearedKeys.get()),
    );
    const findingsByUid = computed(() => {
      const byUid = new Map<string, Finding[]>();

      for (const finding of visible.get()) {
        const found = byUid.get(finding.uid);

        if (found) found.push(finding);
        else byUid.set(finding.uid, [finding]);
      }

      return byUid;
    });
    const update = (change: (cleared: Record<string, number>) => void) =>
      runInAction(() => {
        const current = preferences.clusterChecks ?? defaultClusterChecksPreferences;
        const next = { ...current.cleared };

        change(next);
        preferences.clusterChecks = { ...current, cleared: next };
      });

    return {
      results,
      visible,
      cleared,
      findingsByUid,
      clear: (findings) =>
        update((next) => {
          const now = Date.now();

          for (const finding of findings) next[findingKey(finding)] = now;
        }),
      restore: (findings) =>
        update((next) => {
          for (const finding of findings) delete next[findingKey(finding)];
        }),
    };
  },
});

export default checkResultsInjectable;
