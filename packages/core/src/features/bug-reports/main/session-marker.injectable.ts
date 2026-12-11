/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { rmSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getInjectable } from "@ogre-tools/injectable";
import electronAppInjectable from "../../../main/electron-app/electron-app.injectable";
import bugReportsDirectoryInjectable from "./bug-reports-directory.injectable";
import { SessionMarker } from "./session-marker";

/** Crashpad keeps its dumps in these folders of the crash dumps directory, or in it directly */
const dumpFolders = ["", "completed", "pending", "new", "reports"];

const sessionMarkerInjectable = getInjectable({
  id: "bug-reports-session-marker",
  instantiate: (di) => {
    const directory = di.inject(bugReportsDirectoryInjectable);
    const app = di.inject(electronAppInjectable);
    const file = join(directory, "session.json");

    return new SessionMarker({
      read: async () => {
        try {
          return await readFile(file, "utf8");
        } catch {
          return undefined;
        }
      },
      write: async (text) => {
        await mkdir(directory, { recursive: true });
        await writeFile(file, text);
      },
      removeSync: () => rmSync(file, { force: true }),
      crashDumpSince: async (time) => {
        const root = app.getPath("crashDumps");

        for (const folder of dumpFolders) {
          let names: string[];

          try {
            names = await readdir(join(root, folder));
          } catch {
            continue;
          }

          for (const name of names.filter((name) => name.endsWith(".dmp"))) {
            if ((await stat(join(root, folder, name))).mtimeMs >= time) {
              return true;
            }
          }
        }

        return false;
      },
      now: () => Date.now(),
    });
  },
  causesSideEffects: true,
});

export default sessionMarkerInjectable;
