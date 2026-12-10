/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { frontEndRouteInjectionToken } from "../../../common/front-end-routing/front-end-route-injection-token";

export const gpusRoutePath = "/gpus";

/** Enabled on every cluster: the sidebar item is what shows only where there are GPUs. */
const gpusRouteInjectable = getInjectable({
  id: "gpus-route",

  instantiate: () => ({
    path: gpusRoutePath,
    clusterFrame: true,
    isEnabled: computed(() => true),
  }),

  injectionToken: frontEndRouteInjectionToken,
});

export default gpusRouteInjectable;
