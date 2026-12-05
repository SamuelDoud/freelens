/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash } from "node:crypto";
import { readChangeRecord } from "../common/change-record";

import type { ChainReport } from "../common/log-chain";

/** What the first record of a log names as the one before it. */
export const genesisHash = "genesis";

export const hashLine = (line: string) => createHash("sha256").update(line, "utf8").digest("hex");

const linesOf = (text: string) => text.split("\n").filter((line) => line.trim() !== "");

/**
 * The `prevHash` for the record that is appended to a log with this text: the hash of its last
 * line, whatever that line is. A log written before records carried hashes thus starts its chain
 * at its end, and a line cut by a crash is chained like any other.
 */
export const nextPrevHash = (text: string): string => {
  const last = linesOf(text).at(-1);

  return last === undefined ? genesisHash : hashLine(last);
};

/**
 * Checks the chain of a log: every record that has a `prevHash` must name the hash of the line
 * before it, and no record may lack one after the chain began. Records before the chain began are
 * counted as unchained, and a line that is not JSON (cut by a crash) as incomplete: it is not a
 * record, and not tampering by itself. A change to a line shows at the line after it, so the newest record of a
 * log is vouched for only by the record that follows it, and the end of a log can be cut without
 * a trace.
 *
 * @param partial the text is the end of a larger file, so that its first line is not checked
 */
export const verifyChangeLog = (text: string, { partial = false } = {}): ChainReport => {
  const lines = linesOf(text);
  const breaks: { id: string; startedAt?: string; reason: string }[] = [];
  let chained = 0;
  let unchained = 0;
  let incomplete = 0;

  lines.forEach((line, index) => {
    // The first line of a partial text may be cut, and its predecessor is not there.
    if (partial && index === 0) {
      return;
    }

    let record: ReturnType<typeof readChangeRecord>;

    try {
      record = readChangeRecord(JSON.parse(line));
    } catch {
      // A crash or a full disk cuts a line; the next record is chained over it. A line replaced by
      // garbage shows at that next record, whose prevHash is not the hash of the garbage.
      incomplete++;

      return;
    }

    const at = { id: record?.id ?? `line ${index + 1}`, startedAt: record?.startedAt };

    if (record?.prevHash === undefined) {
      if (chained > 0) {
        breaks.push({ ...at, reason: "it is not chained to the record before it" });
      } else {
        unchained++;
      }

      return;
    }

    chained++;

    // The line before the first whole line of a partial text is not there to compare.
    if (partial && index === 1) {
      return;
    }

    const expected = index === 0 ? genesisHash : hashLine(lines[index - 1]);

    if (record.prevHash !== expected) {
      breaks.push({ ...at, reason: "the record before it was changed or removed" });
    }
  });

  return { intact: breaks.length === 0, chained, unchained, incomplete, breaks: breaks.slice(0, 20) };
};
