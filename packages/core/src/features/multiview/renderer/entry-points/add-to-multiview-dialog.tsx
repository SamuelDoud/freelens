/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import { Dialog } from "../../../../renderer/components/dialog";
import { Wizard, WizardStep } from "../../../../renderer/components/wizard";
import navigateInjectable from "../../../../renderer/navigation/navigate.injectable";
import userPreferencesStateInjectable from "../../../user-preferences/common/state.injectable";
import { addClusterTo, multiViewLayouts, multiViewPath } from "../../common/multiview";
import navigateToMultiViewSettingsInjectable from "../../common/navigate-to-multiview-settings.injectable";
import addToMultiViewStateInjectable from "./add-to-multiview-state.injectable";
import styles from "./entry-points.module.scss";

import type { IObservableValue } from "mobx";

import type { Navigate } from "../../../../renderer/navigation/navigate.injectable";
import type { UserPreferencesState } from "../../../user-preferences/common/state.injectable";
import type { NavigateToMultiViewSettings } from "../../common/navigate-to-multiview-settings.injectable";

interface Dependencies {
  target: IObservableValue<{ clusterId: string; clusterName: string } | undefined>;
  state: UserPreferencesState;
  navigate: Navigate;
  navigateToMultiViewSettings: NavigateToMultiViewSettings;
}

/** Puts a cluster in a multiview the user picks, or in a new one. */
const NonInjectedAddToMultiViewDialog = observer(
  ({ target, state, navigate, navigateToMultiViewSettings }: Dependencies) => {
    const current = target.get();
    const close = () => runInAction(() => target.set(undefined));

    const addTo = (multiviewId: string) => {
      if (!current) {
        return;
      }

      runInAction(() => {
        state.multiviews = state.multiviews.map((view) =>
          view.id === multiviewId ? addClusterTo(view, current.clusterId) : view,
        );
      });
      close();
      navigate(multiViewPath(multiviewId));
    };

    return (
      <Dialog
        isOpen={Boolean(current)}
        close={close}
        className={styles.addDialog}
        data-testid="add-to-multiview-dialog"
      >
        <Wizard header={<h5>{`Add ${current?.clusterName ?? ""} to a multiview`}</h5>} done={close}>
          <WizardStep hideNextBtn prevLabel="Cancel" prev={close}>
            <div className={styles.choices}>
              {state.multiviews.map((view) => {
                const already = Boolean(current && view.clusterIds.includes(current.clusterId));

                return (
                  <button
                    type="button"
                    key={view.id}
                    className={styles.choice}
                    disabled={already}
                    onClick={() => addTo(view.id)}
                    data-testid={`add-to-multiview-${view.id}`}
                  >
                    <Icon material="dashboard" small />
                    <span className={styles.choiceName}>{view.name}</span>
                    <span className="text-secondary">
                      {already
                        ? "has it already"
                        : `${view.clusterIds.length} clusters · ${multiViewLayouts.find(({ id }) => id === view.layout)?.label}`}
                    </span>
                  </button>
                );
              })}
              {state.multiviews.length === 0 && <span className="text-secondary">There is no multiview yet.</span>}
            </div>
            <Button
              primary
              label="New multiview with it"
              onClick={() => {
                if (current) {
                  navigateToMultiViewSettings(undefined, { clusterIds: [current.clusterId] });
                }

                close();
              }}
              data-testid="add-to-new-multiview"
            />
          </WizardStep>
        </Wizard>
      </Dialog>
    );
  },
);

export const AddToMultiViewDialog = withInjectables<Dependencies>(NonInjectedAddToMultiViewDialog, {
  getProps: (di) => ({
    target: di.inject(addToMultiViewStateInjectable),
    state: di.inject(userPreferencesStateInjectable),
    navigate: di.inject(navigateInjectable),
    navigateToMultiViewSettings: di.inject(navigateToMultiViewSettingsInjectable),
  }),
});
