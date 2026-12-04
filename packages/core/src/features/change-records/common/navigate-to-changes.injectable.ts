/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import changesRouteInjectable from "./changes-route.injectable";

const navigateToChangesInjectable = getInjectable({
  id: "navigate-to-change-records",

  instantiate: (di) => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(changesRouteInjectable);

    return () => navigateToRoute(route);
  },
});

export default navigateToChangesInjectable;
