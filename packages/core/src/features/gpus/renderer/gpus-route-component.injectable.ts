/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import gpusRouteInjectable from "../common/gpus-route.injectable";
import { GpusPage } from "./gpus-page";

const gpusRouteComponentInjectable = getInjectable({
  id: "gpus-route-component",
  instantiate: (di) => ({
    route: di.inject(gpusRouteInjectable),
    Component: GpusPage,
  }),
  injectionToken: routeSpecificComponentInjectionToken,
});

export default gpusRouteComponentInjectable;
