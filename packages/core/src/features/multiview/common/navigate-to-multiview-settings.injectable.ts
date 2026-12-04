/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import { newMultiViewId } from "./multiview";
import multiViewSettingsRouteInjectable from "./multiview-settings-route.injectable";

/** Opens the settings of a multiview, or of a new one with `clusterIds` picked already. */
export type NavigateToMultiViewSettings = (multiviewId?: string, newWith?: { clusterIds: readonly string[] }) => void;

/** The query parameter of the clusters a new multiview starts with. */
export const newMultiViewClustersParameter = "clusters";

const navigateToMultiViewSettingsInjectable = getInjectable({
  id: "navigate-to-multiview-settings",

  instantiate: (di): NavigateToMultiViewSettings => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(multiViewSettingsRouteInjectable);

    return (multiviewId = newMultiViewId, newWith) =>
      navigateToRoute(route, {
        parameters: { multiviewId },
        ...(newWith?.clusterIds.length
          ? { query: { [newMultiViewClustersParameter]: newWith.clusterIds.join(",") } }
          : {}),
      });
  },
});

export default navigateToMultiViewSettingsInjectable;
