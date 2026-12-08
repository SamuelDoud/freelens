/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Button } from "@freelensapp/button";
import { Icon } from "@freelensapp/icon";
import { withInjectables } from "@ogre-tools/injectable-react";
import { runInAction } from "mobx";
import { observer } from "mobx-react";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { defaultVisualizationPreferences } from "../../visualizations/common/preferences";
import navigateToTrafficMapInjectable from "../common/navigate-to-traffic-map.injectable";
import styles from "./traffic-map.module.scss";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";

/** What turning the traffic map on costs, in the words every "Turn on" uses. */
export const trafficMapLoads =
  "While its page is open, it lists and watches the Gateway API objects and the Ingresses and reads the Services they send to; it reads the endpoints of a Service when you expand it, or those of every Service in view, a namespace at a time, when you choose to show them, and never watches Pods. Nothing runs while the page is closed.";

interface Dependencies {
  state: UserPreferencesState;
  navigateToTrafficMap: () => void;
}

export const isTrafficMapOn = (state: UserPreferencesState) =>
  (state.visualizations ?? defaultVisualizationPreferences).trafficMap;

export const setTrafficMap = (state: UserPreferencesState, trafficMap: boolean) =>
  runInAction(() => {
    state.visualizations = { ...(state.visualizations ?? defaultVisualizationPreferences), trafficMap };
  });

const NonInjectedTrafficMapOff = observer(({ state }: Dependencies) => (
  <div className={styles.off} data-testid="traffic-map-off">
    <Icon material="hub" className={styles.offIcon} />
    <h2>Traffic Map</h2>
    <p>
      Gateways, their listeners, the routes they serve and the Services those send to, as a graph, with Ingresses beside
      them, what each status condition means, and which route serves a host and path.
    </p>
    <p className={styles.hint}>{trafficMapLoads}</p>
    <Button primary label="Turn on" onClick={() => setTrafficMap(state, true)} data-testid="traffic-map-turn-on" />
    <p className={styles.hint}>It can be turned off again here or in Preferences → App → Visualizations.</p>
  </div>
));

/** The traffic map's page while it is off: what it shows and loads, and the switch. */
export const TrafficMapOff = withInjectables<Dependencies>(NonInjectedTrafficMapOff, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    navigateToTrafficMap: di.inject(navigateToTrafficMapInjectable),
  }),
});

const NonInjectedTrafficMapBanner = observer(({ state, navigateToTrafficMap }: Dependencies) => (
  <div className={styles.banner} data-testid="traffic-map-banner">
    <Icon material="hub" small />
    <span>
      {isTrafficMapOn(state)
        ? "See Gateways, routes and their backends as a graph in the Traffic Map."
        : "The Traffic Map shows Gateways, routes and their backends as a graph. It is off."}
    </span>
    {isTrafficMapOn(state) ? (
      <Button primary label="Open Traffic Map" onClick={navigateToTrafficMap} data-testid="traffic-map-banner-open" />
    ) : (
      <Button
        primary
        label="Turn on"
        tooltip={trafficMapLoads}
        onClick={() => {
          setTrafficMap(state, true);
          navigateToTrafficMap();
        }}
        data-testid="traffic-map-banner-turn-on"
      />
    )}
  </div>
));

/** A line above the lists of the Gateway API kinds that leads to the traffic map. */
export const TrafficMapBanner = withInjectables<Dependencies>(NonInjectedTrafficMapBanner, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    navigateToTrafficMap: di.inject(navigateToTrafficMapInjectable),
  }),
});
