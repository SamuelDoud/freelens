/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { CloudPreferences } from "../../../../cloud/renderer/cloud-preferences";
import { preferenceItemInjectionToken } from "../preference-item-injection-token";

const cloudPreferencesBlockInjectable = getInjectable({
  id: "cloud-preferences-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "cloud-preferences",
    parentId: "cloud-page",
    orderNumber: 10,
    Component: CloudPreferences,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default cloudPreferencesBlockInjectable;
