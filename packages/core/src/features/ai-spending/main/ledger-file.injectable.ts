/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { getInjectable } from "@ogre-tools/injectable";
import joinPathsInjectable from "../../../common/path/join-paths.injectable";
import aiUsageDirectoryInjectable from "./ai-usage-directory.injectable";
import { AiLedgerFile } from "./ledger-file";

/** The ledger rotates past this size; with the one older file kept, it holds at most twice that. */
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

    return new AiLedgerFile({
      file: join(directory, "ledger.jsonl"),
      previousFile: join(directory, "ledger.1.jsonl"),
      maxBytes: ledgerMaxBytes,
      readText,
      appendText: async (path, text) => {
        await mkdir(directory, { recursive: true });
        await appendFile(path, text, "utf8");
      },
      size: async (path) => (await stat(path)).size,
      rename,
    });
  },
});

export default aiLedgerFileInjectable;
