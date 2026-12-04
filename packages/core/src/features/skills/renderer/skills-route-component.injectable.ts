/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { routeSpecificComponentInjectionToken } from "../../../renderer/routes/route-specific-component-injection-token";
import skillsRouteInjectable from "../common/skills-route.injectable";
import { ClusterSkillsPage } from "./cluster-skills-page";

const skillsRouteComponentInjectable = getInjectable({
  id: "skills-route-component",

  instantiate: (di) => ({
    route: di.inject(skillsRouteInjectable),
    Component: ClusterSkillsPage,
  }),

  injectionToken: routeSpecificComponentInjectionToken,
});

export default skillsRouteComponentInjectable;
