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
// The first thing each session logs: it loads its stores, then logs the banner
const firstLineOfSession = /^\w+: \[LENS-EXTENSIONS\]: LOADING \.\.\.$/;
const longestPreamble = 40;

/**
 * The lines of the previous session, from a log the current one has started to write to: those
 * before the stores the current session loads ahead of its start banner.
 */
export const linesOfPreviousSession = (lines: readonly string[]): string[] => {
  const banner = lines.findLastIndex((line) => startBanner.test(line));

  if (banner < 0) {
    return [...lines];
  }

  const start = lines.findLastIndex((line, index) => index < banner && firstLineOfSession.test(line));

  return lines.slice(0, start >= 0 && banner - start <= longestPreamble ? start : banner);
};
