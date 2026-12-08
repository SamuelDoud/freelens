/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sidebarItemInjectionToken } from "@freelensapp/cluster-sidebar";
import { Icon } from "@freelensapp/icon";
import { getInjectable } from "@ogre-tools/injectable";
import { SidebarMenuItem, sidebarMenuItemIds } from "../../../common/sidebar-menu-items-starting-order";
import routeIsActiveInjectable from "../../../renderer/routes/route-is-active.injectable";
import { getClusterPageMenuOrderInjectable } from "../../user-preferences/common/cluster-page-menu-order.injectable";
import controlPlaneRouteInjectable from "../common/control-plane-route.injectable";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { ControlPlaneSidebarTitle } from "./control-plane-sidebar-title";

const id = SidebarMenuItem.ControlPlane;

const controlPlaneSidebarItemInjectable = getInjectable({
  id,

  instantiate: (di) => {
    const route = di.inject(controlPlaneRouteInjectable);
    const getClusterPageMenuOrder = di.inject(getClusterPageMenuOrderInjectable);

    return {
      parentId: null,
      title: <ControlPlaneSidebarTitle />,
      getIcon: () => <Icon material="monitor_heart" />,
      onClick: di.inject(navigateToControlPlaneInjectable),
      isActive: di.inject(routeIsActiveInjectable, route),
      isVisible: route.isEnabled,
      orderNumber: getClusterPageMenuOrder(id, sidebarMenuItemIds[id]),
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default controlPlaneSidebarItemInjectable;
