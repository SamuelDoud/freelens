/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { PreferencePageComponent } from "../../preference-page-component";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

import type { PreferenceItemComponent, PreferencePage } from "../preference-item-injection-token";

const CloudPage: PreferenceItemComponent<PreferencePage> = ({ children, item }) => (
  <PreferencePageComponent title="Cloud" id={item.id}>
    {children}
  </PreferencePageComponent>
);

const cloudPreferencePageInjectable = getInjectable({
  id: "cloud-preference-page",

  instantiate: () => ({
    kind: "page" as const,
    id: "cloud-page",
    parentId: "cloud-tab",
    Component: CloudPage,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default cloudPreferencePageInjectable;
