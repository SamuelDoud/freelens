/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../../renderer/routes/route-specific-component-injection-token";
import multiViewDetailsRouteInjectable from "../../common/multiview-details-route.injectable";
import { MultiViewDetails } from "./multiview-details";

const multiViewDetailsRouteComponentInjectable = getInjectable({
  id: "multiview-details-route-component",

  instantiate: (di) => ({
    route: di.inject(multiViewDetailsRouteInjectable),
    Component: MultiViewDetails,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default multiViewDetailsRouteComponentInjectable;
