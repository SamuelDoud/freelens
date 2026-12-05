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
import navigateToSkillsInjectable from "../common/navigate-to-skills.injectable";
import skillsRouteInjectable from "../common/skills-route.injectable";

const id = SidebarMenuItem.Skills;

const skillsSidebarItemInjectable = getInjectable({
  id,

  instantiate: (di) => {
    const route = di.inject(skillsRouteInjectable);
    const getClusterPageMenuOrder = di.inject(getClusterPageMenuOrderInjectable);

    return {
      parentId: SidebarMenuItem.Intelligence,
      title: "Skills",
      getIcon: () => <Icon material="auto_stories" />,
      onClick: di.inject(navigateToSkillsInjectable),
      isActive: di.inject(routeIsActiveInjectable, route),
      isVisible: route.isEnabled,
      orderNumber: getClusterPageMenuOrder(id, sidebarMenuItemIds[id]),
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default skillsSidebarItemInjectable;
