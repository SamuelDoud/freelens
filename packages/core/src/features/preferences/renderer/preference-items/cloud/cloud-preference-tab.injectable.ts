/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

const cloudPreferenceTabInjectable = getInjectable({
  id: "cloud-preference-tab",

  instantiate: () => ({
    kind: "tab" as const,
    id: "cloud-tab",
    pathId: "cloud",
    parentId: "general-tab-group" as const,
    label: "Cloud",
    // Right after "AI spending".
    orderNumber: 57,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default cloudPreferenceTabInjectable;
