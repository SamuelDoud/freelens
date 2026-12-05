/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ChangeLogDependencies, LogLine } from "../change-log-handlers";

/** The file reading of the change logs over files kept in a map of strings. */
export const fakeLogFileReading = (
  files: Map<string, string>,
): Pick<ChangeLogDependencies, "readTail" | "readLines" | "statFile"> & { readonly reads: { from: number }[] } => {
  const reads: { from: number }[] = [];

  return {
    reads,
    readTail: async (path, maxBytes) => (files.get(path) ?? "").slice(-maxBytes),
    statFile: async (path) => {
      const text = files.get(path);

      return text === undefined ? undefined : { inode: 1, size: Buffer.byteLength(text) };
    },
    readLines: (path, fromByte) =>
      (async function* (): AsyncGenerator<LogLine> {
        reads.push({ from: fromByte });

        const bytes = Buffer.from(files.get(path) ?? "", "utf8").subarray(fromByte);
        let start = 0;

        while (start < bytes.length) {
          const newline = bytes.indexOf(0x0a, start);
          const end = newline === -1 ? bytes.length : newline + 1;

          yield {
            text: bytes.toString("utf8", start, newline === -1 ? bytes.length : newline),
            end: fromByte + end,
            terminated: newline !== -1,
          };
          start = end;
        }
      })(),
  };
};
