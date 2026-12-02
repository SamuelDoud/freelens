/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";

/** The folder of the user's own checks: one or more checks per YAML file. */
const localChecksDirectoryInjectable = getInjectable({
  id: "local-checks-directory",
  instantiate: (di) => di.inject(joinPathsInjectable)(di.inject(directoryForUserDataInjectable), "checks"),
});

export default localChecksDirectoryInjectable;
