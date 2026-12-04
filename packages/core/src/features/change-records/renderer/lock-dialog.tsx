/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react";
import { Dialog } from "../../../renderer/components/dialog";
import { Input } from "../../../renderer/components/input";
import { Select } from "../../../renderer/components/select";
import { Wizard, WizardStep } from "../../../renderer/components/wizard";
import { describeTarget } from "../common/change-record";
import { describeLock, describeLockScope } from "../common/describe";
import { lockScopeFor } from "../common/locks";
import changeIdentityInjectable from "./change-identity.injectable";
import styles from "./change-records.module.scss";
import { LockHeldError } from "./lease-locks";
import lockDialogStateInjectable from "./lock-dialog-state.injectable";
import lockStoreInjectable from "./lock-store.injectable";

import type { IObservableValue } from "mobx";

import type { LockTarget } from "../common/locks";
import type { ChangeIdentity } from "./change-identity.injectable";
import type { LockStore } from "./lock-store.injectable";

interface Dependencies {
  readonly state: IObservableValue<LockTarget | undefined>;
  readonly lockStore: () => LockStore;
  readonly identity: () => ChangeIdentity;
}

const durations = [
  { value: 15 * 60, label: "15 minutes" },
  { value: 60 * 60, label: "1 hour" },
  { value: 4 * 60 * 60, label: "4 hours" },
  { value: 0, label: "Custom…" },
];

const form = observable({ duration: 15 * 60, customMinutes: "30", reason: "", error: "" });

const durationSeconds = () =>
  form.duration > 0 ? form.duration : Math.max(0, Math.round(Number.parseFloat(form.customMinutes) || 0)) * 60;

/**
 * Locks an object for a while: a Namespace with everything in it, a workload with what it owns, or
 * one object. Others who are about to change a covered object in Freelens are told and asked.
 */
const NonInjectedLockDialog = observer(({ state, lockStore, identity }: Dependencies) => {
  const target = state.get();
  const close = () => {
    state.set(undefined);
    runInAction(() => {
      form.error = "";
      form.reason = "";
    });
  };

  const lock = async () => {
    if (!target) return;

    try {
      const [actor, host] = await Promise.all([identity().actor(), identity().host()]);

      await lockStore().leases.take({
        target,
        holder: { user: actor.username, via: "user", host },
        durationSeconds: durationSeconds(),
        reason: form.reason.trim(),
      });
      await lockStore().refresh();
      close();
    } catch (error) {
      const message =
        error instanceof LockHeldError
          ? `Someone else holds it: ${describeLock(error.lock)}.`
          : (error as { code?: number }).code === 403
            ? `You may not create Leases in this namespace: ${String((error as Error).message)}`
            : String(error instanceof Error ? error.message : error);

      runInAction(() => {
        form.error = message;
      });
    }
  };

  return (
    <Dialog isOpen={Boolean(target)} close={close} data-testid="lock-dialog">
      {target && (
        <Wizard header={<h5>Lock {describeTarget(target)}</h5>} done={close}>
          <WizardStep
            next={() => {
              void lock();

              return false;
            }}
            nextLabel="Lock"
            disabledNext={durationSeconds() <= 0}
          >
            <div className={styles.form}>
              <p>
                Locks {describeLockScope({ scope: lockScopeFor(target.kind), target })}. Whoever is about to change it
                in Freelens is told who locked it and why, and asked whether to go ahead. The lock ends on its own when
                its time is up.
              </p>
              <Select
                id="lock-duration"
                themeName="lens"
                options={durations}
                value={form.duration}
                onChange={(option) =>
                  runInAction(() => {
                    form.duration = option?.value ?? 15 * 60;
                  })
                }
              />
              {form.duration === 0 && (
                <Input
                  type="number"
                  min={1}
                  value={form.customMinutes}
                  placeholder="Minutes"
                  onChange={(value) =>
                    runInAction(() => {
                      form.customMinutes = value;
                    })
                  }
                />
              )}
              <Input
                autoFocus
                value={form.reason}
                placeholder="Why: what you are doing, a ticket"
                data-testid="lock-reason"
                onChange={(value) =>
                  runInAction(() => {
                    form.reason = value;
                  })
                }
              />
              {form.error && <p className={styles.removed}>{form.error}</p>}
            </div>
          </WizardStep>
        </Wizard>
      )}
    </Dialog>
  );
});

export const LockDialog = withInjectables<Dependencies>(NonInjectedLockDialog, {
  getProps: (di) => ({
    state: di.inject(lockDialogStateInjectable),
    lockStore: () => di.inject(lockStoreInjectable),
    identity: () => di.inject(changeIdentityInjectable),
  }),
});
