/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import reachabilityRouteInjectable from "./reachability-route.injectable";

/** What the page opens with: the ends of a connection as `namespace/pod`, and a port. */
export interface ReachabilityQuery {
  readonly from?: string;
  readonly to?: string;
  readonly port?: string;
}

export type NavigateToReachability = (query?: ReachabilityQuery) => void;

const navigateToReachabilityInjectable = getInjectable({
  id: "navigate-to-reachability",

  instantiate: (di): NavigateToReachability => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(reachabilityRouteInjectable);

    return (query = {}) =>
      navigateToRoute(route, {
        query: Object.fromEntries(Object.entries(query).filter(([, value]) => value)) as Record<string, string>,
      });
  },
});

export default navigateToReachabilityInjectable;
