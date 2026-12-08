/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import controlPlaneRouteInjectable from "../common/control-plane-route.injectable";
import { ControlPlanePage } from "./control-plane-page";

const controlPlaneRouteComponentInjectable = getInjectable({
  id: "control-plane-route-component",

  instantiate: (di) => ({
    route: di.inject(controlPlaneRouteInjectable),
    Component: ControlPlanePage,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default controlPlaneRouteComponentInjectable;
