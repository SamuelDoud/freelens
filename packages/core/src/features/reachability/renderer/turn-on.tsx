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
import navigateToReachabilityInjectable from "../common/navigate-to-reachability.injectable";
import styles from "./reachability.module.scss";

import type { UserPreferencesState } from "../../user-preferences/common/state.injectable";
import type { NavigateToReachability } from "../common/navigate-to-reachability.injectable";

/** What turning reachability on costs, in the words every "Turn on" uses. */
export const reachabilityLoads =
  "While its page or a pod's or policy's details are open, it lists and watches the network policies, reads the DaemonSets once to find the network plugin, and reads only the pods you pick or the pods of a namespace you show; it never watches Pods. Nothing runs while it is closed.";

interface Dependencies {
  state: UserPreferencesState;
  navigateToReachability: NavigateToReachability;
}

export const isReachabilityOn = (state: UserPreferencesState) =>
  (state.visualizations ?? defaultVisualizationPreferences).reachability;

export const setReachability = (state: UserPreferencesState, reachability: boolean) =>
  runInAction(() => {
    state.visualizations = { ...(state.visualizations ?? defaultVisualizationPreferences), reachability };
  });

const NonInjectedReachabilityOff = observer(({ state }: Dependencies) => (
  <div className={styles.off} data-testid="reachability-off">
    <Icon material="security" className={styles.offIcon} />
    <h2>Reachability</h2>
    <p>
      Whether one pod can reach another under the cluster's NetworkPolicies, which policies select each side and the
      rule that decides; the policies that apply to a pod; a matrix of a namespace's pods and a graph of the flows the
      policies allow. Cilium, Calico and AdminNetworkPolicy policies count where the cluster serves them.
    </p>
    <p className={styles.hint}>{reachabilityLoads}</p>
    <Button primary label="Turn on" onClick={() => setReachability(state, true)} data-testid="reachability-turn-on" />
    <p className={styles.hint}>It can be turned off again here or in Preferences → App → Visualizations.</p>
  </div>
));

/** The reachability page while it is off: what it shows and loads, and the switch. */
export const ReachabilityOff = withInjectables<Dependencies>(NonInjectedReachabilityOff, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    navigateToReachability: di.inject(navigateToReachabilityInjectable),
  }),
});

const NonInjectedReachabilityBanner = observer(({ state, navigateToReachability }: Dependencies) => (
  <div className={styles.banner} data-testid="reachability-banner">
    <Icon material="security" small />
    <span>
      {isReachabilityOn(state)
        ? "Check what these policies let through, pod to pod, in Reachability."
        : "Reachability shows what these policies let through, pod to pod. It is off."}
    </span>
    {isReachabilityOn(state) ? (
      <Button
        primary
        label="Open Reachability"
        onClick={() => navigateToReachability()}
        data-testid="reachability-banner-open"
      />
    ) : (
      <Button
        primary
        label="Turn on"
        tooltip={reachabilityLoads}
        onClick={() => {
          setReachability(state, true);
          navigateToReachability();
        }}
        data-testid="reachability-banner-turn-on"
      />
    )}
  </div>
));

/** A line above the list of NetworkPolicies that leads to the reachability page. */
export const ReachabilityBanner = withInjectables<Dependencies>(NonInjectedReachabilityBanner, {
  getProps: (di) => ({
    state: di.inject(userPreferencesStateInjectable),
    navigateToReachability: di.inject(navigateToReachabilityInjectable),
  }),
});
