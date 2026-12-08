/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import reachabilityRouteInjectable from "../common/reachability-route.injectable";
import { ReachabilityRoute } from "./reachability-route";

const reachabilityRouteComponentInjectable = getInjectable({
  id: "reachability-route-component",

  instantiate: (di) => ({
    route: di.inject(reachabilityRouteInjectable),
    Component: ReachabilityRoute,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default reachabilityRouteComponentInjectable;
