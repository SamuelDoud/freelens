/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { SidebarMenuItem } from "../../../common/sidebar-menu-items-starting-order";
import sidebarStorageInjectable from "../../../renderer/components/layout/sidebar-storage/sidebar-storage.injectable";
import { SidebarTitle } from "../../../renderer/components/layout/sidebar-title";
import checkResultsInjectable from "./check-results.injectable";
import styles from "./cluster-checks.module.scss";

import type { CheckResultsState } from "./check-results.injectable";

/** The count in the badge: three digits at most. */
export const formatCount = (count: number) => (count > 999 ? "999+" : String(count));

/** How many critical and warning findings there are while the checks run. */
const NonInjectedChecksCount = observer(({ state }: { state: CheckResultsState }) => {
  const { running } = state.results.get();
  const findings = state.visible.get();
  const critical = findings.filter((finding) => finding.severity === "critical").length;
  const warning = findings.filter((finding) => finding.severity === "warning").length;
  const count = critical + warning;

  if (!running || count === 0) {
    return null;
  }

  return (
    <span
      className={cssNames(styles.sidebarCount, { [styles.critical]: critical > 0 })}
      title={`${critical} critical, ${warning} warnings`}
      data-testid="checks-sidebar-count"
    >
      {formatCount(count)}
    </span>
  );
});

const ChecksCount = withInjectables<{ state: CheckResultsState }>(NonInjectedChecksCount, {
  getProps: (di, props) => ({ ...props, state: di.inject(checkResultsInjectable) }),
});

/** "Checks", with its finding count. */
export const ChecksSidebarTitle = () => (
  <SidebarTitle label="Checks">
    <ChecksCount />
  </SidebarTitle>
);

const NonInjectedIntelligenceSidebarTitle = observer(({ expanded }: { expanded: () => boolean }) => (
  <SidebarTitle label="Intelligence">{!expanded() && <ChecksCount />}</SidebarTitle>
));

/** "Intelligence"; while it is collapsed, the finding count of Checks inside it stays visible. */
export const IntelligenceSidebarTitle = withInjectables<{ expanded: () => boolean }>(
  NonInjectedIntelligenceSidebarTitle,
  {
    getProps: (di, props) => {
      const storage = di.inject(sidebarStorageInjectable);

      return { ...props, expanded: () => storage.get().expanded[SidebarMenuItem.Intelligence] ?? false };
    },
  },
);
