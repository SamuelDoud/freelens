/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { SidebarTitle, sidebarAdornmentClassName } from "../../../renderer/components/layout/sidebar-title";
import { HealthDot } from "./control-plane-badge";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { IObservableValue } from "mobx";

import type { ControlPlaneStatus } from "../common/summary";

const NonInjectedControlPlaneSidebarTitle = observer(
  ({ status }: { status: IObservableValue<ControlPlaneStatus | undefined> }) => {
    const current = status.get();

    return (
      <SidebarTitle label="Control plane">
        {current && <HealthDot status={current.status} className={sidebarAdornmentClassName} />}
      </SidebarTitle>
    );
  },
);

/**
 * "Control plane", with the health dot of the background probe. The provider is named in the page's
 * header: a badge here would truncate the label at the sidebar's default width.
 */
export const ControlPlaneSidebarTitle = withInjectables<{ status: IObservableValue<ControlPlaneStatus | undefined> }>(
  NonInjectedControlPlaneSidebarTitle,
  { getProps: (di, props) => ({ ...props, status: di.inject(controlPlaneStatusInjectable) }) },
);
