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
import gpusRouteInjectable from "../common/gpus-route.injectable";
import navigateToGpusInjectable from "../common/navigate-to-gpus.injectable";
import gpuInventoryInjectable from "./gpu-inventory.injectable";
import { GpusSidebarTitle } from "./gpus-sidebar-title";

const id = SidebarMenuItem.Gpus;

/** "GPUs", below Nodes, only on a cluster with a node that has GPUs. */
const gpusSidebarItemInjectable = getInjectable({
  id,

  instantiate: (di) => {
    const route = di.inject(gpusRouteInjectable);
    const getClusterPageMenuOrder = di.inject(getClusterPageMenuOrderInjectable);

    return {
      parentId: null,
      title: <GpusSidebarTitle />,
      getIcon: () => <Icon material="memory" />,
      onClick: di.inject(navigateToGpusInjectable),
      isActive: di.inject(routeIsActiveInjectable, route),
      // Injected on use: the command palette of the root frame creates the item too, and has no node store.
      isVisible: computed(() => di.inject(gpuInventoryInjectable).hasGpus.get()),
      orderNumber: getClusterPageMenuOrder(id, sidebarMenuItemIds[id]),
    };
  },

  injectionToken: sidebarItemInjectionToken,
});

export default gpusSidebarItemInjectable;
