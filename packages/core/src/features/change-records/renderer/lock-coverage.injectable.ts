/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { impliedOwners, lockCovers } from "../common/locks";
import lockStoreInjectable from "./lock-store.injectable";

import type { Lock } from "../common/locks";
import type { LockStore } from "./lock-store.injectable";

type ObjectOfList = {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string; readonly ownerReferences?: unknown };
};

export interface LockCoverage {
  /** The live locks that cover an object, anyone's; observable. */
  readonly of: (object: ObjectOfList) => readonly Lock[];
}

/**
 * Which locks cover an object, for the lists and the details. It goes by the object's owner
 * references and names, without reading anything: a change reads the owners from the cluster.
 * Outside a cluster frame (or in a test without one) there are no locks.
 */
const lockCoverageInjectable = getInjectable({
  id: "change-lock-coverage",
  instantiate: (di): LockCoverage => {
    let store: LockStore | undefined | null;

    const lockStore = () => {
      if (store === undefined) {
        try {
          store = di.inject(lockStoreInjectable);
        } catch {
          store = null;
        }
      }

      return store;
    };

    return {
      of: (object) => {
        const live = lockStore()?.live() ?? [];

        if (live.length === 0) {
          return live;
        }

        const candidate = {
          kind: object.kind,
          namespace: object.metadata.namespace,
          name: object.metadata.name,
          owners: impliedOwners(object),
        };

        return live.filter((lock) => lockCovers(lock, candidate));
      },
    };
  },
});

export default lockCoverageInjectable;
