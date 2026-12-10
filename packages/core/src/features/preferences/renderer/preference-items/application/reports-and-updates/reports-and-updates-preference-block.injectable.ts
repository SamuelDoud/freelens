/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../../preference-item-injection-token";
import { ReportsAndUpdates } from "./reports-and-updates";

const reportsAndUpdatesPreferenceBlockInjectable = getInjectable({
  id: "reports-and-updates-preference-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "reports-and-updates",
    parentId: "application-page",
    orderNumber: 37,
    Component: ReportsAndUpdates,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default reportsAndUpdatesPreferenceBlockInjectable;
