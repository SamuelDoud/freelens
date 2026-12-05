/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { getInjectable } from "@ogre-tools/injectable";
import packageJson from "../../../../package.json";
import ensureDirInjectable from "../../../common/fs/ensure-dir.injectable";
import writeFileInjectable from "../../../common/fs/write-file.injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import electronDialogInjectable from "../../../main/electron-app/features/electron-dialog.injectable";
import changeLogDirectoryInjectable from "./change-log-directory.injectable";
import { changeLogHandlers } from "./change-log-handlers";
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

async function* readLines(path: string, fromByte: number) {
  const stream = createReadStream(path, { start: fromByte });
  let pending: Buffer = Buffer.alloc(0);
  let offset = fromByte;

  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);

      let newline = pending.indexOf(0x0a);

      while (newline !== -1) {
        offset += newline + 1;
        yield { text: pending.toString("utf8", 0, newline), end: offset, terminated: true };
        pending = pending.subarray(newline + 1);
        newline = pending.indexOf(0x0a);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }

    throw error;
  }

  if (pending.length > 0) {
    yield { text: pending.toString("utf8"), end: offset + pending.length, terminated: false };
  }
}

const statFile = async (path: string) => {
  try {
    const { ino, size } = await stat(path);

    return { inode: ino, size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }

    throw error;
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
