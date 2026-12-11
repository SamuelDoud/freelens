/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../../preference-item-injection-token";
import { Updates } from "./reports-and-updates";

const updatesPreferenceBlockInjectable = getInjectable({
  id: "updates-preference-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "updates",
    parentId: "application-page",
    orderNumber: 38,
    Component: Updates,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default updatesPreferenceBlockInjectable;
