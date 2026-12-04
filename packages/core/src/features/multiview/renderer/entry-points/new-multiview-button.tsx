/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import navigateToMultiViewSettingsInjectable from "../../common/navigate-to-multiview-settings.injectable";
import styles from "./entry-points.module.scss";

import type { NavigateToMultiViewSettings } from "../../common/navigate-to-multiview-settings.injectable";

interface Dependencies {
  navigateToMultiViewSettings: NavigateToMultiViewSettings;
}

/** The Catalog's button that starts a new multiview. */
const NonInjectedNewMultiViewButton = ({ navigateToMultiViewSettings }: Dependencies) => (
  <button
    type="button"
    className={styles.newMultiView}
    onClick={() => navigateToMultiViewSettings()}
    data-testid="catalog-new-multiview"
  >
    <Icon material="dashboard_customize" small />
    <span>New multiview</span>
  </button>
);

export const NewMultiViewButton = withInjectables<Dependencies>(NonInjectedNewMultiViewButton, {
  getProps: (di) => ({
    navigateToMultiViewSettings: di.inject(navigateToMultiViewSettingsInjectable),
  }),
});
