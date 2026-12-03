/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { kubeObjectDetailItemInjectionToken } from "../../../renderer/components/kube-object-details/kube-object-detail-items/kube-object-detail-item-injection-token";
import { relatedFindings } from "../common/related-findings";
import checkResultsInjectable from "./check-results.injectable";
import { ObjectFindings } from "./object-findings";

/** The findings of an object, of a workload's pods or of a namespace, first in its details. */
const checkFindingsDetailItemInjectable = getInjectable({
  id: "check-findings-detail-item",
  instantiate: (di) => {
    const { visible } = di.inject(checkResultsInjectable);

    return {
      Component: ObjectFindings,
      isFor: (object) =>
        relatedFindings(
          { kind: object.kind, name: object.getName(), namespace: object.getNs(), uid: object.getId() },
          visible.get(),
        ).length > 0,
      orderNumber: -10,
    };
  },
  injectionToken: kubeObjectDetailItemInjectionToken,
});

export default checkFindingsDetailItemInjectable;
