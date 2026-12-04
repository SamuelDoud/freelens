/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import requestClusterActivationInjectable from "../../../cluster/activation/renderer/request-activation.injectable";
import requestClusterDeactivationInjectable from "../../../cluster/activation/renderer/request-deactivation.injectable";
import getClusterByIdInjectable from "../../../cluster/storage/common/get-by-id.injectable";
import userPreferencesStateInjectable from "../../../user-preferences/common/state.injectable";
import styles from "./duplicate-prompts.module.scss";

import type {
  RequestClusterActivation,
  RequestClusterDeactivation,
} from "../../../cluster/activation/common/request-token";
import type { GetClusterById } from "../../../cluster/storage/common/get-by-id.injectable";
import type { UserPreferencesState } from "../../../user-preferences/common/state.injectable";
import type { MultiView } from "../../common/multiview";
import type { MultiViewDuplicates } from "../../common/multiview-duplicates";

export interface DuplicatePromptsProps {
  view: MultiView;
  duplicates: MultiViewDuplicates;
  className?: string;
}

interface Dependencies {
  getClusterById: GetClusterById;
  requestClusterActivation: RequestClusterActivation;
  requestClusterDeactivation: RequestClusterDeactivation;
  state: UserPreferencesState;
}

/**
 * Asks, in one click each, how to resolve clusters of a multiview that are the
 * same cluster and user as another one: the multiview connects only one of
 * them, and never shows the same objects twice.
 */
const NonInjectedDuplicatePrompts = observer(
  ({
    view,
    duplicates,
    className,
    getClusterById,
    requestClusterActivation,
    requestClusterDeactivation,
    state,
  }: DuplicatePromptsProps & Dependencies) => {
    if (!duplicates.inView.size && !duplicates.elsewhere.size) {
      return null;
    }

    const nameOf = (clusterId: string) => getClusterById(clusterId)?.name.get() ?? clusterId;
    const removeFromView = (clusterId: string) =>
      runInAction(() => {
        state.multiviews = state.multiviews.map((each) =>
          each.id === view.id ? { ...each, clusterIds: each.clusterIds.filter((id) => id !== clusterId) } : each,
        );
      });
    const keep = async (kept: string, dropped: string) => {
      removeFromView(dropped);
      await requestClusterDeactivation(dropped);
      await requestClusterActivation({ clusterId: kept, force: true, replaceDuplicate: true });
    };

    return (
      <div className={className ?? styles.prompts} data-testid="multiview-duplicate-prompts">
        {[...duplicates.inView].map(([duplicate, first]) => (
          <div key={duplicate} className={styles.prompt} data-testid={`multiview-duplicate-${duplicate}`}>
            <Icon material="content_copy" small />
            <span className={styles.text}>
              <b>{nameOf(first)}</b> and <b>{nameOf(duplicate)}</b> are the same cluster and user. Use{" "}
              <b>{nameOf(first)}</b> here and disconnect <b>{nameOf(duplicate)}</b>?
            </span>
            <Button
              primary
              label={`Use ${nameOf(first)}, disconnect ${nameOf(duplicate)}`}
              onClick={() => keep(first, duplicate)}
              data-testid={`multiview-duplicate-keep-${first}`}
            />
            <Button
              outlined
              label={`Use ${nameOf(duplicate)} instead`}
              onClick={() => keep(duplicate, first)}
              data-testid={`multiview-duplicate-keep-${duplicate}`}
            />
          </div>
        ))}
        {[...duplicates.elsewhere].map(([member, other]) => (
          <div key={member} className={styles.prompt} data-testid={`multiview-elsewhere-${member}`}>
            <Icon material="content_copy" small />
            <span className={styles.text}>
              <b>{nameOf(member)}</b> is the same cluster and user as <b>{nameOf(other)}</b>, which is connected.
            </span>
            <Button
              primary
              label={`Disconnect ${nameOf(other)} and connect ${nameOf(member)}`}
              onClick={() => requestClusterActivation({ clusterId: member, force: true, replaceDuplicate: true })}
              data-testid={`multiview-elsewhere-replace-${member}`}
            />
          </div>
        ))}
      </div>
    );
  },
);

export const DuplicatePrompts = withInjectables<Dependencies, DuplicatePromptsProps>(NonInjectedDuplicatePrompts, {
  getProps: (di, props) => ({
    ...props,
    getClusterById: di.inject(getClusterByIdInjectable),
    requestClusterActivation: di.inject(requestClusterActivationInjectable),
    requestClusterDeactivation: di.inject(requestClusterDeactivationInjectable),
    state: di.inject(userPreferencesStateInjectable),
  }),
});
