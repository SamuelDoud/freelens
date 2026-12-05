/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { appendFile, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { getInjectable } from "@ogre-tools/injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import aiUsageDirectoryInjectable from "./ai-usage-directory.injectable";
import { AiLedgerFile } from "./ledger-file";

/** A part of a month's file is closed past this size, and the month goes on in a new part. */
const ledgerMaxBytes = 8 * 1024 * 1024;

const readText = async (path: string) => {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }

    throw error;
  }
};

const aiLedgerFileInjectable = getInjectable({
  id: "ai-ledger-file",
  instantiate: (di) => {
    const directory = di.inject(aiUsageDirectoryInjectable);
    const join = di.inject(joinPathsInjectable);

    const inDirectory = (name: string) => join(directory, name);

    return new AiLedgerFile({
      maxBytes: ledgerMaxBytes,
      now: () => Date.now(),
      list: async () => {
        try {
          return await readdir(directory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return [];
          }

          throw error;
        }
      },
      readText: (name) => readText(inDirectory(name)),
      appendText: async (name, text) => {
        await mkdir(directory, { recursive: true });
        await appendFile(inDirectory(name), text, "utf8");
      },
      size: async (name) => (await stat(inDirectory(name))).size,
      rename: (from, to) => rename(inDirectory(from), inDirectory(to)),
      remove: (name) => rm(inDirectory(name), { force: true }),
    });
  },
});

export default aiLedgerFileInjectable;
