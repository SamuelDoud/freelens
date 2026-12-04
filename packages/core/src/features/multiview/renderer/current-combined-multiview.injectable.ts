/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import currentRouteInjectable from "../../../renderer/routes/current-route.injectable";
import routePathParametersInjectable from "../../../renderer/routes/route-path-parameters.injectable";
import userPreferencesStateInjectable from "../../user-preferences/common/state.injectable";
import { isCombined } from "../common/multiview";
import multiViewRouteInjectable from "../common/multiview-route.injectable";

/** The Combined multiview the window shows, if it shows one. */
const currentCombinedMultiViewInjectable = getInjectable({
  id: "current-combined-multiview",
  instantiate: (di) => {
    const currentRoute = di.inject(currentRouteInjectable);
    const route = di.inject(multiViewRouteInjectable);
    const parameters = di.inject(routePathParametersInjectable, route);
    const state = di.inject(userPreferencesStateInjectable);

    return computed(() => {
      if (currentRoute.get() !== route) {
        return undefined;
      }

      const view = state.multiviews.find(({ id }) => id === parameters.get().multiviewId);

      return view && isCombined(view) ? view : undefined;
    });
  },
});

export default currentCombinedMultiViewInjectable;
