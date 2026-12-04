/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { frontEndRouteInjectionToken } from "../../../common/front-end-routing/front-end-route-injection-token";

import type { Route } from "../../../common/front-end-routing/front-end-route-injection-token";

/**
 * The page of a cluster's frame that a Combined multiview shows beside its
 * list: the details of one object, without the rest of the cluster's view.
 */
const multiViewDetailsRouteInjectable = getInjectable({
  id: "multiview-details-route",

  instantiate: (): Route => ({
    path: "/multiview-details",
    clusterFrame: true,
    isEnabled: computed(() => true),
  }),

  injectionToken: frontEndRouteInjectionToken,
});

export default multiViewDetailsRouteInjectable;
