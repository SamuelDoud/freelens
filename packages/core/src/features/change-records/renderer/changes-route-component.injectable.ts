/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import changesRouteInjectable from "../common/changes-route.injectable";
import { ChangesPage } from "./changes-page";

const changesRouteComponentInjectable = getInjectable({
  id: "change-records-route-component",

  instantiate: (di) => ({
    route: di.inject(changesRouteInjectable),
    Component: ChangesPage,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default changesRouteComponentInjectable;
