/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { frontEndRouteInjectionToken } from "../../../common/front-end-routing/front-end-route-injection-token";

export const controlPlaneRoutePath = "/control-plane";

const controlPlaneRouteInjectable = getInjectable({
  id: "control-plane-route",

  instantiate: () => ({
    path: controlPlaneRoutePath,
    clusterFrame: true,
    isEnabled: computed(() => true),
  }),

  injectionToken: frontEndRouteInjectionToken,
});

export default controlPlaneRouteInjectable;
