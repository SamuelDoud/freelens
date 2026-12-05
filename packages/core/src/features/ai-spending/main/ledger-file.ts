/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiFeatureLabels } from "../common/accounting";

import type { AiLedgerEntry } from "../common/accounting";
import type { AiLedger } from "./spend-meter";

export interface AiLedgerFileDependencies {
  /** A part of a month's file is closed past this size, and a new one started. */
  readonly maxBytes: number;
  readonly now: () => number;
  /** The names of the files of the ledger's directory. */
  list: () => Promise<string[]>;
  readText: (name: string) => Promise<string | undefined>;
  appendText: (name: string, text: string) => Promise<void>;
  size: (name: string) => Promise<number>;
  rename: (from: string, to: string) => Promise<void>;
  remove: (name: string) => Promise<void>;
}

/** The files of the ledger before it was kept by month: read as long as they are not old, never written. */
const legacyFiles = ["ledger.1.jsonl", "ledger.jsonl"];

/** How many months of the ledger are kept: the period of a limit never reaches back further. */
export const monthsKept = 13;

const fileNamePattern = /^ledger-(\d{4}-\d{2})(?:\.(\d+))?\.jsonl$/;

/** The local month of a time, as `YYYY-MM`: spending periods are local. */
export const monthOf = (time: number) => {
  const date = new Date(time);

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

const monthFile = (month: string) => `ledger-${month}.jsonl`;
const monthPart = (month: string, part: number) => `ledger-${month}.${part}.jsonl`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The entries of a ledger file, skipping lines that are not entries. */
export function parseLedger(text: string): AiLedgerEntry[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];

    try {
      const entry = JSON.parse(line) as unknown;

      return isRecord(entry) &&
        typeof entry.time === "number" &&
        typeof entry.source === "string" &&
        isRecord(entry.tokens)
        ? [entry as unknown as AiLedgerEntry]
        : [];
    } catch {
      return [];
    }
  });
}

/**
 * A cell that opens with one of these is read as a formula by a spreadsheet: what a model or a
 * cluster put in a name or a note must not run when the export is opened.
 */
const formulaStart = /^[=+\-@\t\r]/;

const csvCell = (value: unknown) => {
  const raw = value === undefined || value === null ? "" : String(value);
  const text = formulaStart.test(raw) ? `'${raw}` : raw;

  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const ledgerCsvHeader = [
  "time",
  "source",
  "kind",
  "model",
  "feature",
  "work",
  "cluster",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "cost_usd",
  "cost",
  "plan_share",
  "event",
  "note",
];

/** The ledger as CSV, oldest first, one row per entry. */
export function toLedgerCsv(entries: readonly AiLedgerEntry[]): string {
  const rows = entries.map((entry) =>
    [
      new Date(entry.time).toISOString(),
      entry.source,
      entry.kind,
      entry.model,
      aiFeatureLabels[entry.feature] ?? entry.feature,
      entry.work,
      entry.clusterName ?? entry.clusterId ?? "",
      entry.tokens.input,
      entry.tokens.output,
      entry.tokens.cacheRead,
      entry.tokens.cacheWrite,
      entry.costUsd === undefined ? "" : entry.costUsd.toFixed(6),
      entry.cost,
      (entry.planShare ?? []).map((part) => `${part.window}=${(part.share * 100).toFixed(2)}%`).join(" "),
      entry.event ?? "",
      entry.note ?? "",
    ]
      .map(csvCell)
      .join(","),
  );

  return `${[ledgerCsvHeader.join(","), ...rows].join("\n")}\n`;
}

/**
 * The usage ledger on disk: one JSON line per entry, in a file for each local month, which is split
 * into parts past `maxBytes` and kept whole: a limit's period is at most a month, and must find all
 * of it. Months older than thirteen are removed.
 */
export class AiLedgerFile implements AiLedger {
  private writing: Promise<void> = Promise.resolve();
  private cleanedIn: string | undefined;

  constructor(private readonly dependencies: AiLedgerFileDependencies) {}

  /** Every entry still kept, oldest file first. */
  async all(): Promise<AiLedgerEntry[]> {
    return this.read(() => true);
  }

  async load(since: number): Promise<AiLedgerEntry[]> {
    const firstMonth = monthOf(since);

    return (await this.read((month) => month >= firstMonth)).filter((entry) => entry.time >= since);
  }

  private async read(wantsMonth: (month: string) => boolean): Promise<AiLedgerEntry[]> {
    const names = await this.dependencies.list();
    const months = names
      .flatMap((name) => {
        const match = fileNamePattern.exec(name);

        return match && wantsMonth(match[1])
          ? [{ name, month: match[1], part: Number(match[2] ?? Number.MAX_SAFE_INTEGER) }]
          : [];
      })
      // Older months first, and in a month the closed parts in order before the file being written
      .sort((left, right) => left.month.localeCompare(right.month) || left.part - right.part);
    const legacy = legacyFiles.filter((name) => names.includes(name));
    const files = [...legacy, ...months.map(({ name }) => name)];
    const texts = await Promise.all(files.map((name) => this.dependencies.readText(name)));

    return texts.flatMap((text) => parseLedger(text ?? ""));
  }

  append(entry: AiLedgerEntry): Promise<void> {
    // One write at a time: closing a part must not lose a line written next to it.
    this.writing = this.writing
      .catch(() => {})
      .then(async () => {
        const month = monthOf(entry.time);
        const file = monthFile(month);
        const size = await this.dependencies.size(file).catch(() => 0);

        if (size > this.dependencies.maxBytes) {
          await this.dependencies.rename(file, monthPart(month, await this.nextPart(month)));
        }

        await this.dependencies.appendText(file, `${JSON.stringify(entry)}\n`);
        await this.removeOldFiles(monthOf(this.dependencies.now()));
      });

    return this.writing;
  }

  private async nextPart(month: string): Promise<number> {
    const parts = (await this.dependencies.list()).flatMap((name) => {
      const match = fileNamePattern.exec(name);

      return match?.[1] === month && match[2] ? [Number(match[2])] : [];
    });

    return Math.max(0, ...parts) + 1;
  }

  /** On the first write of a month: the months past the ones kept, and the files of before the months. */
  private async removeOldFiles(thisMonth: string) {
    if (this.cleanedIn === thisMonth) {
      return;
    }

    this.cleanedIn = thisMonth;

    const [year, month] = thisMonth.split("-").map(Number);
    const first = new Date(year, month - 1 - monthsKept, 1);
    const oldest = monthOf(first.getTime());
    const names = await this.dependencies.list();

    for (const name of names) {
      const match = fileNamePattern.exec(name);

      if (match && match[1] < oldest) {
        await this.dependencies.remove(name).catch(() => {});
      }
    }

    for (const name of legacyFiles.filter((each) => names.includes(each))) {
      const entries = parseLedger((await this.dependencies.readText(name)) ?? "");
      const newest = Math.max(0, ...entries.map((each) => each.time));

      if (newest < first.getTime()) {
        await this.dependencies.remove(name).catch(() => {});
      }
    }
  }
}
