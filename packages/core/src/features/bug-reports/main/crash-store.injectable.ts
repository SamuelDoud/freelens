/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getInjectable } from "@ogre-tools/injectable";
import readFileInjectable from "../../../common/fs/read-file.injectable";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import bugReportsDirectoryInjectable from "./bug-reports-directory.injectable";
import { CrashStore } from "./crash-store";

const crashStoreInjectable = getInjectable({
  id: "bug-reports-crash-store",
  instantiate: (di) => {
    const file = join(di.inject(bugReportsDirectoryInjectable), "crashes.json");
    const readFile = di.inject(readFileInjectable);
    const writeFile = di.inject(writeFileInjectable);

    return new CrashStore({
      read: async () => {
        try {
          return await readFile(file);
        } catch {
          return undefined;
        }
      },
      write: (text) => writeFile(file, text),
      now: () => Date.now(),
      newId: () => randomUUID(),
    });
  },
});

export default crashStoreInjectable;
