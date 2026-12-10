/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { open } from "node:fs/promises";

/** The last lines of a file, reading no more than `maxBytes` from its end. */
export const readLastLines = async (path: string, maxLines: number, maxBytes = 256 * 1024): Promise<string[]> => {
  let handle: Awaited<ReturnType<typeof open>> | undefined;

  try {
    handle = await open(path, "r");

    const { size } = await handle.stat();
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);

    await handle.read(buffer, 0, length, size - length);

    const lines = buffer.toString("utf8").split(/\r?\n/);

    // The first line is likely cut by the read, and the last is empty after the final newline
    if (length < size) {
      lines.shift();
    }

    return lines.filter((line) => line !== "").slice(-maxLines);
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
};

const startBanner = /^\w+: Starting v\S+ of /;
const storeLoading = /^\w+: \[[A-Z0-9-]+\]: (?:LOADING \.\.\.|LOADED from )/;

/**
 * The lines of the previous session, from a log the current one has started to write to: those
 * before the current session's start banner, without the stores it loads before the banner.
 */
export const linesOfPreviousSession = (lines: readonly string[]): string[] => {
  const banner = lines.findLastIndex((line) => startBanner.test(line));
  const before = banner >= 0 ? lines.slice(0, banner) : [...lines];

  while (before.length && storeLoading.test(before[before.length - 1])) {
    before.pop();
  }

  return before;
};
