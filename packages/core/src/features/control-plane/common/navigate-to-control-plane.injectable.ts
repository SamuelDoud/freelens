/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import controlPlaneRouteInjectable from "./control-plane-route.injectable";

const navigateToControlPlaneInjectable = getInjectable({
  id: "navigate-to-control-plane",

  instantiate: (di) => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(controlPlaneRouteInjectable);

    return () => navigateToRoute(route);
  },
});

export default navigateToControlPlaneInjectable;
