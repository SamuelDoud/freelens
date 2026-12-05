/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

import type { LogFileStat, LogLine } from "./change-log-handlers";

/** The lines of a file from a byte offset on, in bounded memory; none when there is no file. */
export async function* readLines(path: string, fromByte: number): AsyncGenerator<LogLine> {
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

export const statFile = async (path: string): Promise<LogFileStat | undefined> => {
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
