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
import checksRouteInjectable from "../common/checks-route.injectable";
import navigateToChecksInjectable from "../common/navigate-to-checks.injectable";
import { ChecksSidebarTitle } from "./checks-sidebar-title";

const id = SidebarMenuItem.Checks;

const clusterChecksSidebarItemInjectable = getInjectable({
  id,

  instantiate: (di) => {
    const route = di.inject(checksRouteInjectable);
    const getClusterPageMenuOrder = di.inject(getClusterPageMenuOrderInjectable);

    return {
      parentId: SidebarMenuItem.Intelligence,
      title: <ChecksSidebarTitle />,
      getIcon: () => <Icon material="fact_check" />,
      onClick: di.inject(navigateToChecksInjectable),
      isActive: di.inject(routeIsActiveInjectable, route),
      isVisible: route.isEnabled,
      orderNumber: getClusterPageMenuOrder(id, sidebarMenuItemIds[id]),
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default clusterChecksSidebarItemInjectable;
