/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import { describeLock } from "../common/describe";
import { isOwnLock } from "../common/locks";
import changeIdentityInjectable from "./change-identity.injectable";
import styles from "./change-records.module.scss";
import lockCoverageInjectable from "./lock-coverage.injectable";
import lockStoreInjectable from "./lock-store.injectable";

import type { KubeObject } from "@freelensapp/kube-object";

import type { Lock } from "../common/locks";
import type { ChangeIdentity } from "./change-identity.injectable";
import type { LockCoverage } from "./lock-coverage.injectable";
import type { LockStore } from "./lock-store.injectable";

interface Dependencies {
  readonly coverage: LockCoverage;
  readonly lockStore: () => LockStore;
  readonly identity: () => ChangeIdentity;
}

const extendBySeconds = 60 * 60;

/** Releases or extends a lock the user holds. */
export const OwnLockActions = ({ lock, lockStore, identity }: { lock: Lock } & Omit<Dependencies, "coverage">) => {
  const extend = async () => {
    const [actor, host] = await Promise.all([identity().actor(), identity().host()]);
    const remaining = Math.max(0, Math.round((lock.expiresAt - Date.now()) / 1000));

    await lockStore().leases.take({
      target: lock.target,
      holder: { user: actor.username, via: lock.holder.via, host, chatId: lock.holder.chatId },
      durationSeconds: remaining + extendBySeconds,
      reason: lock.reason,
      scope: lock.scope,
    });
    await lockStore().refresh();
  };

  const release = async () => {
    await lockStore().leases.release(lock);
    await lockStore().refresh();
  };

  return (
    <>
      <Button plain label="Extend 1 hour" onClick={() => void extend()} data-testid="lock-extend" />
      <Button plain label="Release" onClick={() => void release()} data-testid="lock-release" />
    </>
  );
};

/** Who locked an object or what covers it, at the top of its details. */
const NonInjectedLockBanner = observer(
  ({ object, coverage, lockStore, identity }: Dependencies & { object: KubeObject }) => {
    const locks = coverage.of(object);
    const [me, setMe] = useState<{ user: string; host: string }>();

    useEffect(() => {
      void Promise.all([identity().actor(), identity().host()]).then(([actor, host]) =>
        setMe({ user: actor.username, host }),
      );
    }, []);

    return (
      <>
        {locks.map((lock) => {
          const own = me !== undefined && isOwnLock(lock, me);

          return (
            <div
              key={`${lock.leaseNamespace}/${lock.leaseName}`}
              className={cssNames(styles.lockBanner, { [styles.own]: own })}
              data-testid="lock-banner"
            >
              <Icon small material="lock" />
              <span>{own ? `You hold this lock: ${describeLock(lock)}` : describeLock(lock)}</span>
              {own && !lock.automatic && <OwnLockActions lock={lock} lockStore={lockStore} identity={identity} />}
            </div>
          );
        })}
      </>
    );
  },
);

export const LockBanner = withInjectables<Dependencies, { object: KubeObject }>(NonInjectedLockBanner, {
  getProps: (di, props) => ({
    ...props,
    coverage: di.inject(lockCoverageInjectable),
    lockStore: () => di.inject(lockStoreInjectable),
    identity: () => di.inject(changeIdentityInjectable),
  }),
});
