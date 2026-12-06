/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { withInjectables } from "@ogre-tools/injectable-react";
import { observer } from "mobx-react";
import { SubTitle } from "../../../renderer/components/layout/sub-title";
import { Switch } from "../../../renderer/components/switch";
import { isReachabilityOn, reachabilityLoads, setReachability } from "../../reachability/renderer/turn-on";
import { isTrafficMapOn, setTrafficMap, trafficMapLoads } from "../../traffic-map/renderer/turn-on";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";

interface Dependencies {
  state: UserPreferencesState;
}

const NonInjectedVisualizationsPreference = observer(({ state }: Dependencies) => (
  <section id="visualizations">
    <SubTitle title="Visualizations" />
    <Switch
      checked={isTrafficMapOn(state)}
      onChange={() => setTrafficMap(state, !isTrafficMapOn(state))}
      data-testid="traffic-map-preference"
    >
      Traffic Map
    </Switch>
    <small className="hint">
      Network → Traffic Map: Gateways, listeners, routes and backend Services as a graph, with Ingresses beside them,
      and which route serves a host and path. {trafficMapLoads} While it is on, the AI chat can ask which route serves a
      request.
    </small>
    <Switch
      checked={isReachabilityOn(state)}
      onChange={() => setReachability(state, !isReachabilityOn(state))}
      data-testid="reachability-preference"
    >
      Reachability
    </Switch>
    <small className="hint">
      Network → Reachability: whether one pod can reach another under the cluster's network policies and which rule
      decides, the policies of a pod in its details, and a matrix and a graph of the flows a namespace's policies allow.{" "}
      {reachabilityLoads} While it is on, the AI chat can ask whether a connection is allowed.
    </small>
  </section>
));

export const VisualizationsPreference = withInjectables<Dependencies>(NonInjectedVisualizationsPreference, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
  }),
});
