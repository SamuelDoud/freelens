/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sidebarItemInjectionToken } from "@freelensapp/cluster-sidebar";
import { getInjectable } from "@ogre-tools/injectable";
import networkSidebarItemInjectable from "../../../renderer/components/network/network-sidebar-item.injectable";
import routeIsActiveInjectable from "../../../renderer/routes/route-is-active.injectable";
import navigateToTrafficMapInjectable from "../common/navigate-to-traffic-map.injectable";
import trafficMapRouteInjectable from "../common/traffic-map-route.injectable";

// Shown whether the traffic map is on or off: its page is where it is turned on.
const trafficMapSidebarItemInjectable = getInjectable({
  id: "sidebar-item-traffic-map",

  instantiate: (di) => {
    const route = di.inject(trafficMapRouteInjectable);

    return {
      parentId: networkSidebarItemInjectable.id,
      title: "Traffic Map",
      onClick: di.inject(navigateToTrafficMapInjectable),
      isActive: di.inject(routeIsActiveInjectable, route),
      isVisible: route.isEnabled,
      orderNumber: 32,
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default trafficMapSidebarItemInjectable;
