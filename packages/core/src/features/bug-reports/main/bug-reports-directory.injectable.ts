/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { join } from "node:path";
import { getInjectable } from "@ogre-tools/injectable";
import directoryForUserDataInjectable from "../../../common/app-paths/directory-for-user-data/directory-for-user-data.injectable";

/** Where the crash summaries and the session marker are kept, on this machine only */
const bugReportsDirectoryInjectable = getInjectable({
  id: "bug-reports-directory",
  instantiate: (di) => join(di.inject(directoryForUserDataInjectable), "bug-reports"),
});

export default bugReportsDirectoryInjectable;
