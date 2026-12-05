/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import trafficMapRouteInjectable from "../common/traffic-map-route.injectable";
import { TrafficMapRoute } from "./traffic-map-route";

const trafficMapRouteComponentInjectable = getInjectable({
  id: "traffic-map-route-component",

  instantiate: (di) => ({
    route: di.inject(trafficMapRouteInjectable),
    Component: TrafficMapRoute,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default trafficMapRouteComponentInjectable;
