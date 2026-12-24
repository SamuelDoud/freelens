/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { compareShallow, compareStructural, computed, observable, runInAction } from "mobx";
import { isLockLive } from "../common/locks";
import changeSettingsInjectable from "./change-settings.injectable";
import changeKubeAccessInjectable from "./kube-access.injectable";
import { LeaseLocks } from "./lease-locks";

import type { Lock } from "../common/locks";

/** How often the locks are read again while the cluster is open. */
const refreshIntervalMs = 20_000;

export interface LockStore {
  readonly leases: LeaseLocks;
  /** The locks Freelens took in the cluster, live or not, as last read. */
  readonly all: () => readonly Lock[];
  /** The live ones, now. */
  readonly live: () => readonly Lock[];
  /** Reads them again; resolves with what it read. */
  readonly refresh: () => Promise<readonly Lock[]>;
  /** Whether the user may not list leases: the locks are then unknown. */
  readonly unavailable: () => string | undefined;
  /** The time the store last ticked, for expiry: observable, so views update as locks run out. */
  readonly now: () => number;
}

const lockStoreInjectable = getInjectable({
  id: "change-lock-store",
  instantiate: (di): LockStore => {
    const settings = di.inject(changeSettingsInjectable);
    const leases = new LeaseLocks({
      kube: di.inject(changeKubeAccessInjectable),
      now: () => Date.now(),
      clusterScopedNamespace: () => settings.clusterScopedNamespace(),
    });
    // A read that finds the locks as they were keeps the ones it has: every row of a list asks for them.
    const locks = observable.box<readonly Lock[]>([], { deep: false, equals: compareStructural });
    const error = observable.box<string | undefined>(undefined);
    const tick = observable.box(Date.now());
    // One filtered array for every row that asks, until a lock comes, changes or runs out: the tick
    // alone filters them again without telling the rows.
    const liveLocks = computed(() => locks.get().filter((lock) => isLockLive(lock, tick.get())), {
      equals: compareShallow,
    });
    let timer: ReturnType<typeof setInterval> | undefined;

    const refresh = async () => {
      try {
        const read = await leases.list();

        runInAction(() => {
          locks.set(read);
          error.set(undefined);
          tick.set(Date.now());
        });

        return read;
      } catch (failure) {
        runInAction(() => error.set(String(failure instanceof Error ? failure.message : failure)));

        return locks.get();
      }
    };

    const start = () => {
      if (!timer) {
        timer = setInterval(() => void refresh(), refreshIntervalMs);
        void refresh();
      }
    };

    return {
      leases,
      all: () => {
        start();

        return locks.get();
      },
      live: () => {
        start();

        return liveLocks.get();
      },
      refresh,
      unavailable: () => error.get(),
      now: () => tick.get(),
    };
  },
});

export default lockStoreInjectable;
