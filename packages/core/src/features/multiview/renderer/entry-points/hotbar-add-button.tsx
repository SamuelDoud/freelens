/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import navigateToAddClusterInjectable from "../../../../common/front-end-routing/routes/add-cluster/navigate-to-add-cluster.injectable";
import { MenuActions, MenuItem } from "../../../../renderer/components/menu";
import navigateToMultiViewSettingsInjectable from "../../common/navigate-to-multiview-settings.injectable";
import styles from "./hotbar-add-button.module.scss";

import type { NavigateToMultiViewSettings } from "../../common/navigate-to-multiview-settings.injectable";

interface Dependencies {
  navigateToMultiViewSettings: NavigateToMultiViewSettings;
  navigateToAddCluster: () => void;
}

/** The "+" at the end of the cluster bar: what can be added to it. */
const NonInjectedHotbarAddButton = ({ navigateToMultiViewSettings, navigateToAddCluster }: Dependencies) => (
  <div className={styles.add} data-testid="hotbar-add">
    <MenuActions
      id="hotbar-add-menu"
      triggerIcon={{ material: "add", tooltip: "Add to the cluster bar", className: styles.trigger }}
    >
      <MenuItem onClick={() => navigateToMultiViewSettings()} data-testid="hotbar-add-new-multiview">
        <Icon material="dashboard_customize" interactive={false} />
        <span className="title">New multiview</span>
      </MenuItem>
      <MenuItem onClick={() => navigateToAddCluster()} data-testid="hotbar-add-cluster">
        <Icon material="add_box" interactive={false} />
        <span className="title">Add cluster from kubeconfig</span>
      </MenuItem>
    </MenuActions>
  </div>
);

export const HotbarAddButton = withInjectables<Dependencies>(NonInjectedHotbarAddButton, {
  // Injected on use: the cluster bar renders where navigating is not set up, as in its tests.
  getProps: (di) => ({
    navigateToMultiViewSettings: (...args) => di.inject(navigateToMultiViewSettingsInjectable)(...args),
    navigateToAddCluster: () => di.inject(navigateToAddClusterInjectable)(),
  }),
});
