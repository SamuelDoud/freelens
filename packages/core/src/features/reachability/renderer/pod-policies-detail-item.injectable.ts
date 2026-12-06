/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { kubeObjectMatchesToKindAndApiVersion } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-matches-to-kind-and-api-version";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { PodPolicies } from "./pod-policies";
import { isReachabilityOn } from "./turn-on";

const isPod = kubeObjectMatchesToKindAndApiVersion("Pod", ["v1"]);

/** A Pod's network policies, after its own details, while reachability is on. */
const podPoliciesDetailItemInjectable = getInjectable({
  id: "pod-policies-detail-item",
  instantiate: (di) => {
    const state = di.inject(userPreferencesStateInjectable);

    return {
      Component: PodPolicies,
      isFor: (object) => isPod(object) && isReachabilityOn(state),
      orderNumber: 15,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default podPoliciesDetailItemInjectable;
