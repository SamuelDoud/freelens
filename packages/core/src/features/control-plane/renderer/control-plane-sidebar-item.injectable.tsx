/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { sidebarItemInjectionToken } from "@freelensapp/cluster-sidebar";
import { Icon } from "@freelensapp/icon";
import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { SidebarMenuItem, sidebarMenuItemIds } from "../../../common/sidebar-menu-items-starting-order";
import routeIsActiveInjectable from "../../../renderer/routes/route-is-active.injectable";
import { getClusterPageMenuOrderInjectable } from "../../user-preferences/common/cluster-page-menu-order.injectable";
import { controlPlanePageRoutes } from "../common/control-plane-page-routes.injectable";
import navigateToControlPlaneInjectable from "../common/navigate-to-control-plane.injectable";
import { controlPlanePageOf, controlPlanePages, isPagePublished } from "../common/pages";
import { ControlPlaneSidebarTitle } from "./control-plane-sidebar-title";
import controlPlaneStatusInjectable from "./control-plane-status.injectable";

import type { ControlPlanePageId } from "../common/pages";

const id = SidebarMenuItem.ControlPlane;

/** "Control plane", which opens to its overview and one item per part of the control plane. */
export const controlPlaneSidebarItemInjectable = getInjectable({
  id,

  instantiate: (di) => {
    const getClusterPageMenuOrder = di.inject(getClusterPageMenuOrderInjectable);

    return {
      parentId: null,
      title: <ControlPlaneSidebarTitle />,
      getIcon: () => <Icon material="monitor_heart" />,
      onClick: () => di.inject(navigateToControlPlaneInjectable)(),
      orderNumber: getClusterPageMenuOrder(id, sidebarMenuItemIds[id]),
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

/** A page's item, shown only when the cluster's platform publishes something the page shows. */
const pageItem = (page: ControlPlanePageId) =>
  getInjectable({
    id: `${id}-${page}`,

    instantiate: (di) => {
      const route = di.inject(controlPlanePageRoutes[page]);
      const status = di.inject(controlPlaneStatusInjectable);
      const navigateToControlPlane = di.inject(navigateToControlPlaneInjectable);

      return {
        parentId: id,
        title: controlPlanePageOf(page).title,
        onClick: () => navigateToControlPlane(page),
        isActive: di.inject(routeIsActiveInjectable, route),
        isVisible: computed(
          () => route.isEnabled.get() && isPagePublished(controlPlanePageOf(page), status.get()?.provider.notPublished),
        ),
        orderNumber: (controlPlanePages.findIndex((each) => each.id === page) + 1) * 10,
      };
    },

    injectionToken: sidebarItemInjectionToken,
  });

export const controlPlaneOverviewSidebarItemInjectable = pageItem("overview");
export const controlPlaneApiServerSidebarItemInjectable = pageItem("apiserver");
export const controlPlaneFlowControlSidebarItemInjectable = pageItem("flowcontrol");
export const controlPlaneStorageSidebarItemInjectable = pageItem("storage");
export const controlPlaneSchedulerSidebarItemInjectable = pageItem("scheduler");
export const controlPlaneControllerManagerSidebarItemInjectable = pageItem("controller-manager");
export const controlPlaneWebhooksSidebarItemInjectable = pageItem("webhooks");
