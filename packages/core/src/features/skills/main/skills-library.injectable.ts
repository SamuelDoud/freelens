/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import defaultSkillsFolderInjectable from "./default-skills-folder.injectable";
import { SkillsLibrary } from "./skills-library";
import skillsStateInjectable from "./skills-state.injectable";

const skillsLibraryInjectable = getInjectable({
  id: "skills-library",
  instantiate: (di) => {
    const state = di.inject(skillsStateInjectable);
    const defaultFolder = di.inject(defaultSkillsFolderInjectable);

    return new SkillsLibrary(() => state.load().folder || defaultFolder);
  },
});

export default skillsLibraryInjectable;
