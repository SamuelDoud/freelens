/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { preferenceItemInjectionToken } from "../../preferences/renderer/preference-items/preference-item-injection-token";
import { SkillsPreferences } from "./skills-preferences";

const skillsPreferencesBlockInjectable = getInjectable({
  id: "skills-preferences-block",

  instantiate: () => ({
    kind: "block" as const,
    id: "skills-preferences",
    parentId: "ai-page",
    orderNumber: 20,
    Component: SkillsPreferences,
  }),

  injectionToken: preferenceItemInjectionToken,
});

export default skillsPreferencesBlockInjectable;
