/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { byNewestFirst, matchesChangeRecordFilter, readChangeRecord } from "../common/change-record";
import { isLogClusterId } from "../common/channels";
import { toJsonLines, toOtlpLogs } from "../common/export";
import { nextPrevHash, verifyChangeLog } from "./log-chain";

import type { ChangeRecord, ChangeRecordFilter } from "../common/change-record";
import type { ChangeExportFormat } from "../common/export";

export interface ChangeLogDependencies {
  readonly directory: string;
  readonly join: (...parts: string[]) => string;
  readonly ensureDirectory: (path: string) => Promise<void>;
  readonly appendFile: (path: string, text: string) => Promise<void>;
  /** The end of a file, at most this many bytes of it; empty when there is no file. */
  readonly readTail: (path: string, maxBytes: number) => Promise<string>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  /** Asks the user where to save; undefined when they cancel. */
  readonly chooseSaveFile: (defaultName: string, format: ChangeExportFormat) => Promise<string | undefined>;
  readonly freelensVersion: string;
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

        await dependencies.appendFile(
          path,
          `${lineBreak}${JSON.stringify({ ...checked, prevHash: nextPrevHash(tail) })}\n`,
        );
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
    verify: async ({ clusterId }: { readonly clusterId: string }) => {
      const text = await dependencies.readTail(pathOf(clusterId), listTailBytes);

      return verifyChangeLog(text, { partial: Buffer.byteLength(text) >= listTailBytes });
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
