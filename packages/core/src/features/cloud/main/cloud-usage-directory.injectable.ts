/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";

/** The folder of the cloud call inventory, one small file a month, in the user data folder. */
const cloudUsageDirectoryInjectable = getInjectable({
  id: "cloud-usage-directory",
  instantiate: (di) => di.inject(joinPathsInjectable)(di.inject(directoryForUserDataInjectable), "cloud-usage"),
});

export default cloudUsageDirectoryInjectable;
