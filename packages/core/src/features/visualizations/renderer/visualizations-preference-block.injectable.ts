/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../../preferences/renderer/preference-items/preference-item-injection-token";
import { VisualizationsPreference } from "./visualizations-preference";

const visualizationsPreferenceBlockInjectable = getInjectable({
  id: "visualizations-preference-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "visualizations",
    parentId: "application-page",
    // Right after the appearance
    orderNumber: 12,
    Component: VisualizationsPreference,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default visualizationsPreferenceBlockInjectable;
