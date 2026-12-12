/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { compareStructural, observable, onBecomeObserved, onBecomeUnobserved, runInAction } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { controlPlaneStatusChannel } from "../common/channels";

import type { IObservableValue } from "mobx";

import type { ControlPlaneStatus } from "../common/summary";

/** How often the cluster frame asks main; main sends `GET /readyz` at most every five minutes itself. */
export const statusPollMs = 60_000;

/**
 * What the background probe knows about the hosted cluster's control plane, for the sidebar's dot
 * and the overview's strip. It is asked while something shows it, which is while the frame lives.
 */
const controlPlaneStatusInjectable = getInjectable({
  id: "control-plane-status",
  instantiate: (di): IObservableValue<ControlPlaneStatus | undefined> => {
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = di.inject(hostedClusterIdInjectable);
    // Main answers with the status it holds, which changes at most every five minutes: an answer like
    // the last one leaves the sidebar's dot and the overview's strip as they are.
    const status = observable.box<ControlPlaneStatus | undefined>(undefined, {
      deep: false,
      equals: compareStructural,
    });
    let timer: ReturnType<typeof setInterval> | undefined;

    const refresh = async () => {
      if (!clusterId) return;

      try {
        const next = await requestFromChannel(controlPlaneStatusChannel, { clusterId });

        runInAction(() => status.set(next));
      } catch {
        // The next poll tries again; the dot stays as it was.
      }
    };

    onBecomeObserved(status, () => {
      void refresh();
      timer = setInterval(() => void refresh(), statusPollMs);
    });
    onBecomeUnobserved(status, () => {
      clearInterval(timer);
      timer = undefined;
    });

    return status;
  },
});

export default controlPlaneStatusInjectable;
