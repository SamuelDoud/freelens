/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { open } from "node:fs/promises";
import { getInjectable } from "@ogre-tools/injectable";
import packageJson from "../../../../package.json";
import ensureDirInjectable from "../../../common/fs/ensure-dir.injectable";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import electronDialogInjectable from "../../../main/electron-app/features/electron-dialog.injectable";
import changeLogDirectoryInjectable from "./change-log-directory.injectable";
import { changeLogHandlers } from "./change-log-handlers";
import { readLines, statFile } from "./read-log-lines";
import type { FileHandle } from "node:fs/promises";

const readTail = async (path: string, maxBytes: number): Promise<string> => {
  let file: FileHandle;

  try {
    file = await open(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }

    throw error;
  }

  try {
    const { size } = await file.stat();
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);

    await file.read(buffer, 0, length, size - length);

    return buffer.toString("utf8");
  } finally {
    await file.close();
  }
};

const changeLogHandlersInjectable = getInjectable({
  id: "change-log-handlers",
  instantiate: (di) => {
    const dialog = di.inject(electronDialogInjectable);
    const ensureDirectory = di.inject(ensureDirInjectable);

    return changeLogHandlers({
      directory: di.inject(changeLogDirectoryInjectable),
      join: di.inject(joinPathsInjectable),
      ensureDirectory: (path) => ensureDirectory(path),
      appendFile: async (path, text) => {
        const file = await open(path, "a");

        try {
          await file.appendFile(text, "utf8");
        } finally {
          await file.close();
        }
      },
      readTail,
      readLines,
      statFile,
      writeFile: di.inject(writeFileInjectable),
      chooseSaveFile: async (defaultName, format) => {
        const { canceled, filePath } = await dialog.showSaveDialog({
          title: "Export the changes",
          buttonLabel: "Export",
          defaultPath: defaultName,
          filters:
            format === "otlp"
              ? [{ name: "OpenTelemetry logs (JSON)", extensions: ["json"] }]
              : [{ name: "JSON lines", extensions: ["jsonl"] }],
        });

        return canceled ? undefined : filePath;
      },
      freelensVersion: packageJson.version,
    });
  },
});

export default changeLogHandlersInjectable;
