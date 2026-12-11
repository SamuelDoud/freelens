/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import gpusRouteInjectable from "./gpus-route.injectable";

export type NavigateToGpus = () => void;

const navigateToGpusInjectable = getInjectable({
  id: "navigate-to-gpus",

  instantiate: (di): NavigateToGpus => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(gpusRouteInjectable);

    return () => navigateToRoute(route);
  },
});

export default navigateToGpusInjectable;
