/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observableHistoryInjectionToken } from "@freelensapp/routing";
import { Spinner } from "@freelensapp/spinner";
import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { lazy, Suspense } from "react";
import { TabLayout } from "../../../renderer/components/layout/tab-layout";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { isReachabilityOn, ReachabilityOff } from "./turn-on";

import type { ObservableHistory } from "@freelensapp/routing";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";

// The page, its worker and the layout load only once reachability is turned on and opened.
const Reachability = lazy(() => import("./reachability").then(({ Reachability }) => ({ default: Reachability })));

interface Dependencies {
  state: UserPreferencesState;
  history: ObservableHistory<unknown>;
}

// Opened again with other ends, as from a pod's menu while the page is shown, the page starts over with them.
const queryKey = (history: ObservableHistory<unknown>) =>
  ["from", "to", "port"].map((name) => history.searchParams.get(name) ?? "").join("\n");

const NonInjectedReachabilityRoute = observer(({ state, history }: Dependencies) =>
  isReachabilityOn(state) ? (
    <Suspense fallback={<Spinner center />}>
      <Reachability key={queryKey(history)} />
    </Suspense>
  ) : (
    <TabLayout scrollable>
      <ReachabilityOff />
    </TabLayout>
  ),
);

export const ReachabilityRoute = withInjectables<Dependencies>(NonInjectedReachabilityRoute, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    history: di.inject(observableHistoryInjectionToken),
  }),
});
