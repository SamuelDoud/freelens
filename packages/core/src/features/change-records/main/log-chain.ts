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

/** Where a verification is, so that it can go on from there when the log grew. */
export interface ChainVerifierState {
  /** Lines seen, blank ones included: the number a line has in the file. */
  readonly lines: number;
  /** The hash of the last line that was not blank. */
  readonly previousHash?: string;
  readonly chained: number;
  readonly unchained: number;
  readonly incomplete: number;
  readonly breaks: readonly ChainBreak[];
  readonly breakCount: number;
}

type ChainBreak = ChainReport["breaks"][number];

const maxReportedBreaks = 20;

export interface ChainVerifier {
  /** The next line of the file, without its newline. */
  readonly push: (line: string) => void;
  readonly report: () => ChainReport;
  readonly state: () => ChainVerifierState;
}

/**
 * Checks the chain of a log line by line, so that a log of any size is checked in bounded memory:
 * every record that has a `prevHash` must name the hash of the line before it, and no record may
 * lack one after the chain began. Records before the chain began are counted as unchained, and a
 * line that is not JSON (cut by a crash) as incomplete: it is not a record, and not tampering by
 * itself. A change to a line shows at the line after it, so the newest record of a log is vouched
 * for only by the record that follows it, and the end of a log can be cut without a trace.
 */
export const createChainVerifier = (from?: ChainVerifierState): ChainVerifier => {
  let lines = from?.lines ?? 0;
  let previousHash = from?.previousHash;
  let chained = from?.chained ?? 0;
  let unchained = from?.unchained ?? 0;
  let incomplete = from?.incomplete ?? 0;
  let breakCount = from?.breakCount ?? 0;
  const breaks: ChainBreak[] = [...(from?.breaks ?? [])];

  const addBreak = (found: ChainBreak) => {
    breakCount++;

    if (breaks.length < maxReportedBreaks) {
      breaks.push(found);
    }
  };

  const push = (line: string) => {
    lines++;

    if (line.trim() === "") {
      return;
    }

    const hash = hashLine(line);
    const before = previousHash;

    previousHash = hash;

    let record: ReturnType<typeof readChangeRecord>;

    try {
      record = readChangeRecord(JSON.parse(line));
    } catch {
      // A crash or a full disk cuts a line; the next record is chained over it. A line replaced by
      // garbage shows at that next record, whose prevHash is not the hash of the garbage.
      incomplete++;

      return;
    }

    const at = { id: record?.id ?? `line ${lines}`, line: lines, startedAt: record?.startedAt };

    if (record?.prevHash === undefined) {
      if (chained > 0) {
        addBreak({ ...at, reason: "it is not chained to the record before it" });
      } else {
        unchained++;
      }

      return;
    }

    chained++;

    if (record.prevHash !== (before ?? genesisHash)) {
      addBreak({ ...at, reason: "the record before it was changed or removed" });
    }
  };

  return {
    push,
    report: () => ({ intact: breakCount === 0, chained, unchained, incomplete, breaks: [...breaks] }),
    state: () => ({ lines, previousHash, chained, unchained, incomplete, breaks: [...breaks], breakCount }),
  };
};

/** Checks the chain of a log held in memory. */
export const verifyChangeLog = (text: string): ChainReport => {
  const verifier = createChainVerifier();

  for (const line of text.split("\n")) {
    verifier.push(line);
  }

  return verifier.report();
};
