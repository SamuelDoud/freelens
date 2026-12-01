/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import checksRouteInjectable from "./checks-route.injectable";

const navigateToChecksInjectable = getInjectable({
  id: "navigate-to-cluster-checks",

  instantiate: (di) => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(checksRouteInjectable);

    return () => navigateToRoute(route);
  },
});

export default navigateToChecksInjectable;
