/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import changeIdentityInjectable from "./change-identity.injectable";
import { ChangePipeline } from "./change-pipeline";
import confirmChangeInjectable from "./confirm-change.injectable";
import changeKubeAccessInjectable from "./kube-access.injectable";
import lockStoreInjectable from "./lock-store.injectable";
import recordChangeInjectable from "./record-change.injectable";

/** The one way the cluster frame changes its cluster. */
const changePipelineInjectable = getInjectable({
  id: "change-pipeline",
  instantiate: (di) => {
    const identity = di.inject(changeIdentityInjectable);
    const lockStore = di.inject(lockStoreInjectable);
    const confirmChange = di.inject(confirmChangeInjectable);

    return new ChangePipeline({
      kube: di.inject(changeKubeAccessInjectable),
      actor: identity.actor,
      host: identity.host,
      locks: (target) => lockStore.leases.listFor(target),
      holdLock: (target, holder) => lockStore.leases.hold(target, holder),
      record: di.inject(recordChangeInjectable),
      ask: confirmChange(),
      now: () => Date.now(),
      newId: () => globalThis.crypto.randomUUID(),
    });
  },
});

export default changePipelineInjectable;
