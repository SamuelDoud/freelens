/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Spinner } from "@freelensapp/spinner";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { lazy, Suspense } from "react";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { isTrafficMapOn, TrafficMapOff } from "./turn-on";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";

// The map, its layout worker and dagre load only once the map is turned on and opened.
const TrafficMap = lazy(() => import("./traffic-map").then(({ TrafficMap }) => ({ default: TrafficMap })));

interface Dependencies {
  state: UserPreferencesState;
}

const NonInjectedTrafficMapRoute = observer(({ state }: Dependencies) =>
  isTrafficMapOn(state) ? (
    <Suspense fallback={<Spinner center />}>
      <TrafficMap />
    </Suspense>
  ) : (
    <TabLayout scrollable>
      <TrafficMapOff />
    </TabLayout>
  ),
);

export const TrafficMapRoute = withInjectables<Dependencies>(NonInjectedTrafficMapRoute, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
  }),
});
