/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../../preference-item-injection-token";
import { CrashReports } from "./reports-and-updates";

const crashReportsPreferenceBlockInjectable = getInjectable({
  id: "crash-reports-preference-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "crash-reports",
    parentId: "application-page",
    orderNumber: 37,
    Component: CrashReports,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default crashReportsPreferenceBlockInjectable;
