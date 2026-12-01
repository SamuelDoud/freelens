/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed, observable, reaction, runInAction } from "mobx";
import { runChecks } from "../common/all-checks";
import checkStoresInjectable from "./check-stores.injectable";

import type { IComputedValue } from "mobx";

import type { CheckInputs, Finding } from "../common/finding";

/** How often, at most, the checks run again while objects change, and at least, for the ones that depend on time. */
const intervalMs = 1_000;
const clockTickMs = 60_000;

export interface ClusterCheckFindings {
  readonly findings: IComputedValue<readonly Finding[]>;
  /** Whether every list the checks read has loaded once. */
  readonly isLoaded: IComputedValue<boolean>;
  /**
   * Runs the checks until the returned function is called. Only the Checks page does, because it
   * also loads every list of every namespace: elsewhere the stores hold the selected namespaces
   * only, and the checks would find, say, a Service without pods whose pods are not loaded.
   */
  readonly run: () => () => void;
}

/**
 * The findings of every check over what the stores hold. While they run, they run again at most
 * once a second while objects change, so that a busy cluster's watch events do not run them for
 * every event, and once a minute without a change, for the checks of how long something lasted.
 */
const clusterCheckFindingsInjectable = getInjectable({
  id: "cluster-check-findings",
  instantiate: (di): ClusterCheckFindings => {
    const stores = di.inject(checkStoresInjectable);
    const findings = observable.box<readonly Finding[]>([], { deep: false });
    let runners = 0;
    let stop: (() => void) | undefined;

    const start = () => {
      const clock = observable.box(Date.now());
      const timer = setInterval(() => clock.set(Date.now()), clockTickMs);
      const dispose = reaction(
        () => {
          clock.get();

          return Object.fromEntries(Object.entries(stores).map(([list, store]) => [list, store.items.slice()]));
        },
        (lists) => {
          const result = runChecks({ ...(lists as unknown as Omit<CheckInputs, "now">), now: clock.get() });

          runInAction(() => findings.set(result));
        },
        { delay: intervalMs, fireImmediately: true },
      );

      return () => {
        clearInterval(timer);
        dispose();
      };
    };

    return {
      findings: computed(() => findings.get()),
      isLoaded: computed(() => Object.values(stores).every((store) => store.isLoaded || store.failedLoading)),
      run: () => {
        if (runners++ === 0) {
          stop = start();
        }

        return () => {
          if (--runners === 0) {
            stop?.();
            stop = undefined;
          }
        };
      },
    };
  },
});

export default clusterCheckFindingsInjectable;
