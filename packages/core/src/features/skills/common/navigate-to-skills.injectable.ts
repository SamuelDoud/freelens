/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { navigateToRouteInjectionToken } from "../../../common/front-end-routing/navigate-to-route-injection-token";
import skillsRouteInjectable from "./skills-route.injectable";

const navigateToSkillsInjectable = getInjectable({
  id: "navigate-to-skills",

  instantiate: (di) => {
    const navigateToRoute = di.inject(navigateToRouteInjectionToken);
    const route = di.inject(skillsRouteInjectable);

    return () => navigateToRoute(route);
  },
});

export default navigateToSkillsInjectable;
