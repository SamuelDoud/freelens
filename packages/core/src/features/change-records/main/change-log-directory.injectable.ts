/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";

/** The folder of the change logs: one file of JSON lines per cluster. */
const changeLogDirectoryInjectable = getInjectable({
  id: "change-log-directory",
  instantiate: (di) => di.inject(joinPathsInjectable)(di.inject(directoryForUserDataInjectable), "change-records"),
});

export default changeLogDirectoryInjectable;
