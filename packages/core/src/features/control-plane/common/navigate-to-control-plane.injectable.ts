/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import { controlPlanePageRoutes } from "./control-plane-page-routes.injectable";

import type { ControlPlanePageId } from "./pages";

export type NavigateToControlPlane = (page?: ControlPlanePageId) => void;

const navigateToControlPlaneInjectable = getInjectable({
  id: "navigate-to-control-plane",

  instantiate: (di): NavigateToControlPlane => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);

    return (page = "overview") => navigateToRoute(di.inject(controlPlanePageRoutes[page]));
  },
});

export default navigateToControlPlaneInjectable;
