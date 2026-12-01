/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import checksRouteInjectable from "../common/checks-route.injectable";
import { ClusterChecks } from "./cluster-checks";

const clusterChecksRouteComponentInjectable = getInjectable({
  id: "cluster-checks-route-component",

  instantiate: (di) => ({
    route: di.inject(checksRouteInjectable),
    Component: ClusterChecks,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default clusterChecksRouteComponentInjectable;
