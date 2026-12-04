/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { AiSpendingPreferences } from "../../../../ai-spending/renderer/spending-preferences";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

const aiSpendingPreferencesBlockInjectable = getInjectable({
  id: "ai-spending-preferences-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "ai-spending-preferences",
    parentId: "ai-spending-page",
    orderNumber: 10,
    Component: AiSpendingPreferences,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default aiSpendingPreferencesBlockInjectable;
