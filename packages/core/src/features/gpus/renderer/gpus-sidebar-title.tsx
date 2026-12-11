/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cssNames } from "@freelensapp/utilities";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { SidebarTitle, sidebarAdornmentClassName } from "../../../renderer/components/layout/sidebar-title";
import checkResultsInjectable from "../../cluster-checks/renderer/check-results.injectable";
import styles from "./gpus.module.scss";

import type { CheckResultsState } from "../../cluster-checks/renderer/check-results.injectable";

const NonInjectedGpusSidebarTitle = observer(({ checkResults }: { checkResults: CheckResultsState }) => {
  const severities = new Set(
    checkResults.visible
      .get()
      .filter(({ checkId }) => checkId.startsWith("gpu-"))
      .map(({ severity }) => severity),
  );
  const status = severities.has("critical") ? "critical" : severities.has("warning") ? "warning" : undefined;

  return (
    <SidebarTitle label="GPUs">
      {status && (
        <span
          className={cssNames(styles.dot, styles[status], sidebarAdornmentClassName)}
          title={status === "critical" ? "A GPU has a critical problem" : "A GPU needs attention"}
          data-testid="gpus-sidebar-dot"
          data-status={status}
        />
      )}
    </SidebarTitle>
  );
});

/** "GPUs", with a dot when the GPU checks found something: nothing when all is well. */
export const GpusSidebarTitle = withInjectables<{ checkResults: CheckResultsState }>(NonInjectedGpusSidebarTitle, {
  getProps: (di, props) => ({ ...props, checkResults: di.inject(checkResultsInjectable) }),
});
