/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import { setLoadBalancerSweepChannel } from "../common/channels";
import loadBalancerEnvironmentInjectable from "./load-balancer-environment.injectable";

import type { CloudId } from "../../cloud/common/clouds";
import type { SweepItem, SweepReport } from "../common/cloud";

/** The plan is worked out again at most this often: a new suspicious object waits at most this long. */
export const planIntervalMs = 60_000;

export interface LoadBalancerSweep {
  /** The last sweep's results, while the checks run. */
  report(): SweepReport | undefined;
  /** The cloud tied to the cluster, as last asked; undefined before, or without one. */
  cloud(): CloudId | undefined;
  /**
   * Gives the main process the objects to sweep, worked out by `items` at most once a minute, and
   * sends them only when they changed. Without tied credentials it asks nothing of `items`.
   */
  plan(items: () => SweepItem[]): void;
  /** Stops the sweep, when the checks stop. */
  stop(): void;
  receive(clusterId: string, report: SweepReport): void;
}

const loadBalancerSweepInjectable = getInjectable({
  id: "load-balancer-sweep",
  instantiate: (di): LoadBalancerSweep => {
    const environment = di.inject(loadBalancerEnvironmentInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const clusterId = environment.clusterId;
    const report = observable.box<SweepReport | undefined>(undefined, { deep: false });
    const cloud = observable.box<CloudId | undefined>(undefined);
    let lastPlanAt = 0;
    let sent = "";
    let active = false;

    const send = (items: readonly SweepItem[] | undefined) => {
      const key = JSON.stringify(items ?? []);

      if (!clusterId || key === sent) return;

      sent = key;
      void requestFromChannel(setLoadBalancerSweepChannel, { clusterId, ...(items?.length ? { items } : {}) })
        .then((answer) => active && answer && runInAction(() => report.set(answer)))
        .catch(() => {});
    };

    return {
      report: () => report.get(),
      cloud: () => cloud.get(),
      plan: (items) => {
        const now = Date.now();

        if (now - lastPlanAt < planIntervalMs) return;

        lastPlanAt = now;
        active = true;

        void environment.cloud().then((tied) => {
          runInAction(() => cloud.set(tied));

          // Only AWS and Google Cloud have load balancers Freelens reads; elsewhere nothing is asked of main.
          if (tied === "aws" || tied === "gcp") send(items());
          else if (sent) send(undefined);
        });
      },
      stop: () => {
        active = false;
        lastPlanAt = 0;

        if (sent) send(undefined);

        runInAction(() => report.set(undefined));
      },
      receive: (from, received) => {
        if (from === clusterId && active) runInAction(() => report.set(received));
      },
    };
  },
});

export default loadBalancerSweepInjectable;
