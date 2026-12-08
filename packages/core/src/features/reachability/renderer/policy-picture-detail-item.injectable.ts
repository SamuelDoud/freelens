/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { isNetworkPolicy } from "../../../renderer/components/kube-object-details/kube-object-detail-items/implementations/network-policy-detail-item.injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { PolicyPicture } from "./policy-picture";
import { isReachabilityOn } from "./turn-on";

/** A NetworkPolicy's picture, after its own details, while reachability is on. */
const policyPictureDetailItemInjectable = getInjectable({
  id: "policy-picture-detail-item",
  instantiate: (di) => {
    const state = di.inject(userPreferencesStateInjectable);

    return {
      Component: PolicyPicture,
      isFor: (object) => isNetworkPolicy(object) && isReachabilityOn(state),
      orderNumber: 15,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default policyPictureDetailItemInjectable;
