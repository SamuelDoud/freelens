/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { shell } from "electron";
import ensureDirInjectable from "../../../common/fs/ensure-dir.injectable";
import readDirectoryInjectable from "../../../common/fs/read-directory.injectable";
import readFileInjectable from "../../../common/fs/read-file.injectable";
import removePathInjectable from "../../../common/fs/remove.injectable";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import localChecksDirectoryInjectable from "./local-checks-directory.injectable";
import { localChecksHandlers } from "./local-checks-handlers";

const localChecksHandlersInjectable = getInjectable({
  id: "local-checks-handlers",
  instantiate: (di) => {
    const readDirectory = di.inject(readDirectoryInjectable);

    return localChecksHandlers({
      directory: di.inject(localChecksDirectoryInjectable),
      join: di.inject(joinPathsInjectable),
      ensureDirectory: di.inject(ensureDirInjectable),
      readDirectory: (path) => readDirectory(path),
      readFile: di.inject(readFileInjectable),
      writeFile: di.inject(writeFileInjectable),
      remove: di.inject(removePathInjectable),
      openPath: (path) => shell.openPath(path),
    });
  },
});

export default localChecksHandlersInjectable;
