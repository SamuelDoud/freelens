/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { byNewestFirst, matchesChangeRecordFilter, readChangeRecord } from "../common/change-record";
import { isLogClusterId } from "../common/channels";
import { toJsonLines, toOtlpLogs } from "../common/export";
import { createChainVerifier, nextPrevHash } from "./log-chain";

import type { ChangeRecord, ChangeRecordFilter } from "../common/change-record";
import type { ChangeExportFormat } from "../common/export";
import type { ChainReport } from "../common/log-chain";
import type { ChainVerifierState } from "./log-chain";

export interface ChangeLogDependencies {
  readonly directory: string;
  readonly join: (...parts: string[]) => string;
  readonly ensureDirectory: (path: string) => Promise<void>;
  readonly appendFile: (path: string, text: string) => Promise<void>;
  /** The end of a file, at most this many bytes of it; empty when there is no file. */
  readonly readTail: (path: string, maxBytes: number) => Promise<string>;
  /**
   * The lines of a file from a byte offset on, one at a time, in bounded memory; none when there is
   * no file. `end` is the offset after the line, its newline included when it has one.
   */
  readonly readLines: (path: string, fromByte: number) => AsyncIterable<LogLine>;
  /** What identifies the file and its size now; undefined when there is no file. */
  readonly statFile: (path: string) => Promise<LogFileStat | undefined>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  /** Asks the user where to save; undefined when they cancel. */
  readonly chooseSaveFile: (defaultName: string, format: ChangeExportFormat) => Promise<string | undefined>;
  readonly freelensVersion: string;
}

export interface LogLine {
  readonly text: string;
  readonly end: number;
  /** False for the last line of a file that does not end in a newline: a crash may have cut it. */
  readonly terminated: boolean;
}

export interface LogFileStat {
  readonly inode: number;
  readonly size: number;
}

/** Where the verification of one log stopped, to go on from when only this process appended since. */
interface VerifiedLog {
  readonly inode: number;
  /** The size of the file when it was verified. */
  readonly size: number;
  /** The bytes of this process's appends to the log when it was verified. */
  readonly appendedBytes: number;
  /** The end of the last whole line: the next verification starts there. */
  readonly offset: number;
  readonly state: ChainVerifierState;
  readonly report: ChainReport;
}

// A record with a diff is a few kilobytes at most: this keeps thousands of the newest.
const listTailBytes = 16 * 1024 * 1024;
const exportTailBytes = 256 * 1024 * 1024;
const defaultListLimit = 2000;
// A record's line is far shorter: the end of the file holds its last line whole.
const lastLineBytes = 1024 * 1024;

const logFileName = (clusterId: string) => {
  if (!isLogClusterId(clusterId)) {
    throw new Error(`Not a cluster id: ${JSON.stringify(clusterId)}`);
  }

  return `${clusterId}.jsonl`;
};

/** The records of a log's text; a line that is cut or not a record is skipped. */
export const parseChangeLog = (text: string): ChangeRecord[] =>
  text
    .split("\n")
    .flatMap((line) => {
      if (!line.trim()) {
        return [];
      }

      try {
        const record = readChangeRecord(JSON.parse(line));

        return record ? [record] : [];
      } catch {
        return [];
      }
    })
    .sort(byNewestFirst);

/**
 * What the main process does for the change logs: one append-only file of JSON lines per cluster in
 * the user data folder. A cluster id never names a file outside it.
 */
export const changeLogHandlers = (dependencies: ChangeLogDependencies) => {
  const pathOf = (clusterId: string) => dependencies.join(dependencies.directory, logFileName(clusterId));
  // Appends to one log follow each other: each carries the hash of the line before it.
  const appending = new Map<string, Promise<unknown>>();
  const appendedBytes = new Map<string, number>();
  const verified = new Map<string, VerifiedLog>();

  const verifyFrom = async (path: string, previous: VerifiedLog | undefined, size: number, inode: number) => {
    const verifier = createChainVerifier(previous?.state);
    let committed = { offset: previous?.offset ?? 0, state: verifier.state() };

    for await (const line of dependencies.readLines(path, committed.offset)) {
      // A line without its newline may be cut, or be written right now: it counts in the report but
      // the next verification reads it again.
      const before = line.terminated ? undefined : verifier.state();

      verifier.push(line.text);

      if (line.terminated) {
        committed = { offset: line.end, state: verifier.state() };
      } else if (before) {
        committed = { ...committed, state: before };
      }
    }

    const report = verifier.report();

    return {
      inode,
      size,
      appendedBytes: appendedBytes.get(path) ?? 0,
      offset: committed.offset,
      state: committed.state,
      report,
    } satisfies VerifiedLog;
  };

  return {
    append: async ({ clusterId, record }: { readonly clusterId: string; readonly record: ChangeRecord }) => {
      const path = pathOf(clusterId);
      const checked = readChangeRecord(record);

      if (!checked) {
        throw new Error("Not a change record");
      }

      const append = async () => {
        await dependencies.ensureDirectory(dependencies.directory);

        const tail = await dependencies.readTail(path, lastLineBytes);
        // A line cut by a crash has no newline: the record must not join it.
        const lineBreak = tail !== "" && !tail.endsWith("\n") ? "\n" : "";

        const text = `${lineBreak}${JSON.stringify({ ...checked, prevHash: nextPrevHash(tail) })}\n`;

        await dependencies.appendFile(path, text);
        appendedBytes.set(path, (appendedBytes.get(path) ?? 0) + Buffer.byteLength(text));
      };
      const done = (appending.get(path) ?? Promise.resolve()).then(append, append);

      appending.set(path, done);

      try {
        await done;
      } finally {
        if (appending.get(path) === done) {
          appending.delete(path);
        }
      }
    },
    /**
     * Checks the whole log, line by line. Unless `fresh`, it goes on from where the last check
     * stopped when the log only grew by what this process appended since.
     */
    verify: async ({ clusterId, fresh }: { readonly clusterId: string; readonly fresh?: boolean }) => {
      const path = pathOf(clusterId);

      // An append in flight would make the size differ from the bytes counted for it.
      await appending.get(path)?.catch(() => {});

      const file = await dependencies.statFile(path);

      if (!file) {
        verified.delete(path);

        return createChainVerifier().report();
      }

      const previous = verified.get(path);
      const grewByOwnAppends =
        previous !== undefined &&
        !fresh &&
        previous.inode === file.inode &&
        file.size === previous.size + ((appendedBytes.get(path) ?? 0) - previous.appendedBytes);

      if (grewByOwnAppends && file.size === previous.size) {
        return previous.report;
      }

      const result = await verifyFrom(path, grewByOwnAppends ? previous : undefined, file.size, file.inode);

      verified.set(path, result);

      return result.report;
    },
    list: async ({ clusterId, limit }: { readonly clusterId: string; readonly limit?: number }) => {
      const text = await dependencies.readTail(pathOf(clusterId), listTailBytes);

      return parseChangeLog(text).slice(0, Math.max(1, Math.min(limit ?? defaultListLimit, 10_000)));
    },
    export: async ({
      clusterId,
      clusterName,
      format,
      filter,
    }: {
      readonly clusterId: string;
      readonly clusterName: string;
      readonly format: ChangeExportFormat;
      readonly filter?: ChangeRecordFilter;
    }) => {
      const records = parseChangeLog(await dependencies.readTail(pathOf(clusterId), exportTailBytes))
        .filter((record) => matchesChangeRecordFilter(record, filter ?? {}))
        // Oldest first, as a log reads.
        .reverse();
      const safeName = clusterName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "cluster";
      const file = await dependencies.chooseSaveFile(
        `freelens-changes-${safeName}.${format === "otlp" ? "otlp.json" : "jsonl"}`,
        format,
      );

      if (!file) {
        return { count: records.length };
      }

      const text =
        format === "otlp"
          ? `${JSON.stringify(toOtlpLogs(records, { clusterName, freelensVersion: dependencies.freelensVersion }))}\n`
          : toJsonLines(records);

      await dependencies.writeFile(file, text);

      return { file, count: records.length };
    },
  };
};
