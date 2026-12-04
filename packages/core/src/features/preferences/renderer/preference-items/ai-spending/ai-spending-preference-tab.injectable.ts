/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

const aiSpendingPreferenceTabInjectable = getInjectable({
  id: "ai-spending-preference-tab",

  instantiate: () => ({
    kind: "tab" as const,
    id: "ai-spending-tab",
    pathId: "ai-spending",
    parentId: "general-tab-group" as const,
    label: "AI spending",
    // Right after "AI".
    orderNumber: 56,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default aiSpendingPreferenceTabInjectable;
