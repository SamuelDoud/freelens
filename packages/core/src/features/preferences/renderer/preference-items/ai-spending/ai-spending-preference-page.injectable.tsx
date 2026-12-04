/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { PreferencePageComponent } from "../../preference-page-component";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

import type { PreferenceItemComponent, PreferencePage } from "../preference-item-injection-token";

const AiSpendingPage: PreferenceItemComponent<PreferencePage> = ({ children, item }) => (
  <PreferencePageComponent title="AI spending" id={item.id}>
    {children}
  </PreferencePageComponent>
);

const aiSpendingPreferencePageInjectable = getInjectable({
  id: "ai-spending-preference-page",

  instantiate: () => ({
    kind: "page" as const,
    id: "ai-spending-page",
    parentId: "ai-spending-tab",
    Component: AiSpendingPage,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default aiSpendingPreferencePageInjectable;
