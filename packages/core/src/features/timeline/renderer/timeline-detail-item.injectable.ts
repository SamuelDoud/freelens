/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { timelineKinds } from "../common/collect";
import { Timeline } from "./timeline";

const kinds = new Set<string>(timelineKinds);

/** An object's timeline, after the details of its kind and before its Events. Only in a cluster frame. */
const timelineDetailItemInjectable = getInjectable({
  id: "timeline-detail-item",
  instantiate: (di) => {
    let inClusterFrame: boolean | undefined;

    // Resolved on first use, and false where the frame has no cluster (or in a test without one).
    const isInClusterFrame = () => {
      if (inClusterFrame === undefined) {
        try {
          inClusterFrame = Boolean(di.inject(hostedClusterIdInjectable));
        } catch {
          inClusterFrame = false;
        }
      }

      return inClusterFrame;
    };

    return {
      Component: Timeline,
      isFor: (object) => kinds.has(object.kind) && isInClusterFrame(),
      orderNumber: 20,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default timelineDetailItemInjectable;
