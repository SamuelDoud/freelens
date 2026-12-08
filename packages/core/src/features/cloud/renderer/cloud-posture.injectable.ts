/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { getInjectable } from "@ogre-tools/injectable";
import { observable, runInAction } from "mobx";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { getCloudPostureChannel } from "../common/state";

import type { CloudPostureReport, CloudPostureState } from "../common/posture";

export interface CloudPostureMirror {
  /** The posture report while the checks watch it; undefined for a cluster without a cloud, or before it is read. */
  readonly report: () => CloudPostureReport | undefined;
  readonly state: () => CloudPostureState | undefined;
  /** Asks the main process for the posture, and takes what it sends after, until the returned function is called. */
  readonly watch: () => () => void;
  readonly receive: (clusterId: string, posture: CloudPostureState) => void;
}

/** The cloud posture of the cluster of this frame, as the main process reads it. */
const cloudPostureInjectable = getInjectable({
  id: "cloud-posture",
  instantiate: (di): CloudPostureMirror => {
    const clusterId = di.inject(hostedClusterIdInjectable);
    const requestFromChannel = di.inject(requestFromChannelInjectionToken);
    const current = observable.box<CloudPostureState | undefined>(undefined, { deep: false });
    let watchers = 0;

    const set = (posture: CloudPostureState | undefined) => runInAction(() => current.set(posture));

    return {
      report: () => {
        const posture = current.get();

        return posture?.state === "ready" ? posture.report : undefined;
      },
      state: () => current.get(),
      watch: () => {
        watchers += 1;

        if (watchers === 1 && clusterId) {
          void requestFromChannel(getCloudPostureChannel, clusterId)
            .then((posture) => watchers > 0 && set(posture))
            .catch(() => {});
        }

        return () => {
          watchers = Math.max(0, watchers - 1);
        };
      },
      receive: (from, posture) => {
        if (from === clusterId && watchers > 0) {
          set(posture);
        }
      },
    };
  },
});

export default cloudPostureInjectable;
