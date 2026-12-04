/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { aiFeatureLabels } from "../common/accounting";

import type { AiLedgerEntry } from "../common/accounting";
import type { AiLedger } from "./spend-meter";

export interface AiLedgerFileDependencies {
  readonly file: string;
  /** The file it rotates to: one older file is kept. */
  readonly previousFile: string;
  readonly maxBytes: number;
  readText: (path: string) => Promise<string | undefined>;
  appendText: (path: string, text: string) => Promise<void>;
  size: (path: string) => Promise<number>;
  rename: (from: string, to: string) => Promise<void>;
}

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

const csvCell = (value: unknown) => {
  const text = value === undefined || value === null ? "" : String(value);

  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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
 * The usage ledger on disk: one JSON line per entry, rotated when it grows past `maxBytes`, so
 * that it never holds more than two files' worth.
 */
export class AiLedgerFile implements AiLedger {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: AiLedgerFileDependencies) {}

  async all(): Promise<AiLedgerEntry[]> {
    const [previous, current] = await Promise.all([
      this.dependencies.readText(this.dependencies.previousFile),
      this.dependencies.readText(this.dependencies.file),
    ]);

    return [...parseLedger(previous ?? ""), ...parseLedger(current ?? "")];
  }

  async load(since: number): Promise<AiLedgerEntry[]> {
    return (await this.all()).filter((entry) => entry.time >= since);
  }

  append(entry: AiLedgerEntry): Promise<void> {
    // One write at a time: a rotation must not lose a line written next to it.
    this.writing = this.writing
      .catch(() => {})
      .then(async () => {
        const size = await this.dependencies.size(this.dependencies.file).catch(() => 0);

        if (size > this.dependencies.maxBytes) {
          await this.dependencies.rename(this.dependencies.file, this.dependencies.previousFile);
        }

        await this.dependencies.appendText(this.dependencies.file, `${JSON.stringify(entry)}\n`);
      });

    return this.writing;
  }
}
