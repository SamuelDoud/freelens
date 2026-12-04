/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { join } from "node:path";
import { getInjectable } from "@ogre-tools/injectable";
import appPathsInjectable from "../../../common/app-paths/app-paths.injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";

/**
 * The skills folder: where the user set it, else "Freelens/skills" in their documents, where
 * people look for their own files. A test profile keeps its skills in the profile.
 */
const defaultSkillsFolderInjectable = getInjectable({
  id: "default-skills-folder",
  instantiate: (di) =>
    process.env.FREELENS_INTEGRATION_TESTING_DIR
      ? join(di.inject(directoryForUserDataInjectable), "skills")
      : join(di.inject(appPathsInjectable).documents, "Freelens", "skills"),
});

export default defaultSkillsFolderInjectable;
