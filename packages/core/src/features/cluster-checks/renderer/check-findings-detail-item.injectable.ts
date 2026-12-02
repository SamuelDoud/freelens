/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import checkResultsInjectable from "./check-results.injectable";
import { ObjectFindings } from "./object-findings";

/** The findings of an object, first in its details, for any kind. */
const checkFindingsDetailItemInjectable = getInjectable({
  id: "check-findings-detail-item",
  instantiate: (di) => {
    const { findingsByUid } = di.inject(checkResultsInjectable);

    return {
      Component: ObjectFindings,
      isFor: (object) => findingsByUid.get().has(object.getId()),
      orderNumber: -10,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default checkFindingsDetailItemInjectable;
