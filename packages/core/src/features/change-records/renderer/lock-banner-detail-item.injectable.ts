/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { LockBanner } from "./lock-banner";
import lockCoverageInjectable from "./lock-coverage.injectable";

/** The locks that cover an object, first in its details. */
const lockBannerDetailItemInjectable = getInjectable({
  id: "change-lock-banner-detail-item",
  instantiate: (di) => {
    const coverage = di.inject(lockCoverageInjectable);

    return {
      Component: LockBanner,
      isFor: (object) => coverage.of(object).length > 0,
      orderNumber: -20,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default lockBannerDetailItemInjectable;
