/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { HealthDot, ProviderBadge } from "./control-plane-badge";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { IObservableValue } from "mobx";

import type { ControlPlaneStatus } from "../common/summary";

const NonInjectedControlPlaneSidebarTitle = observer(
  ({ status }: { status: IObservableValue<ControlPlaneStatus | undefined> }) => {
    const current = status.get();

    return (
      <>
        Control plane
        {current && (
          <>
            <ProviderBadge
              badge={current.provider.badge}
              preview={current.provider.preview}
              title={current.provider.name}
            />
            <HealthDot status={current.status} />
          </>
        )}
      </>
    );
  },
);

/** "Control plane", with the provider's badge and the health dot of the background probe. */
export const ControlPlaneSidebarTitle = withInjectables<{ status: IObservableValue<ControlPlaneStatus | undefined> }>(
  NonInjectedControlPlaneSidebarTitle,
  { getProps: (di, props) => ({ ...props, status: di.inject(controlPlaneStatusInjectable) }) },
);
