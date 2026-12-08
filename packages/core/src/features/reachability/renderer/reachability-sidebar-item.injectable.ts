/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sidebarItemInjectionToken } from "@freelensapp/cluster-sidebar";
import { getInjectable } from "@ogre-tools/injectable";
import networkSidebarItemInjectable from "../../../renderer/components/network/network-sidebar-item.injectable";
import routeIsActiveInjectable from "../../../renderer/routes/route-is-active.injectable";
import navigateToReachabilityInjectable from "../common/navigate-to-reachability.injectable";
import reachabilityRouteInjectable from "../common/reachability-route.injectable";

// Shown whether reachability is on or off, beside Network Policies: its page is where it is turned on.
const reachabilitySidebarItemInjectable = getInjectable({
  id: "sidebar-item-reachability",

  instantiate: (di) => {
    const route = di.inject(reachabilityRouteInjectable);
    const navigateToReachability = di.inject(navigateToReachabilityInjectable);

    return {
      parentId: networkSidebarItemInjectable.id,
      title: "Reachability",
      onClick: () => navigateToReachability(),
      isActive: di.inject(routeIsActiveInjectable, route),
      isVisible: route.isEnabled,
      orderNumber: 41,
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default reachabilitySidebarItemInjectable;
