/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import catalogCategoryRegistryInjectable from "../../../../common/catalog/category-registry.injectable";
import { beforeMainFrameStartsSecondInjectionToken } from "../../../../renderer/before-frame-starts/tokens";
import addToMultiViewStateInjectable from "./add-to-multiview-state.injectable";

/** "Add to multiview" on the menu of every cluster, in the Catalog and the cluster bar. */
const addToMultiViewMenuItemInjectable = getInjectable({
  id: "add-to-multiview-menu-item",
  instantiate: (di) => ({
    run: () => {
      const target = di.inject(addToMultiViewStateInjectable);

      di.inject(catalogCategoryRegistryInjectable)
        .getForGroupKind("entity.k8slens.dev", "KubernetesCluster")
        ?.on("contextMenuOpen", (entity, context) => {
          context.menuItems.push({
            title: "Add to multiview",
            icon: "dashboard_customize",
            onClick: () => runInAction(() => target.set({ clusterId: entity.getId(), clusterName: entity.getName() })),
          });
        });
    },
  }),
  injectionToken: beforeMainFrameStartsSecondInjectionToken,
});

export default addToMultiViewMenuItemInjectable;
