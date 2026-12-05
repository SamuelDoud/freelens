/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { AiLedgerFile, parseLedger, toLedgerCsv } from "./ledger-file";

import type { AiLedgerEntry } from "../common/accounting";

const entry = (time: number, note?: string): AiLedgerEntry => ({
  time,
  source: "claude",
  kind: "subscription",
  model: "haiku",
  feature: "check-model",
  work: "background",
  clusterName: "kwok, perf",
  tokens: { input: 10, output: 2, cacheRead: 100, cacheWrite: 0 },
  costUsd: 0.0001,
  cost: "reported",
  planShare: [{ window: "five_hour", share: 0.01 }],
  ...(note ? { note } : {}),
});

const at = (year: number, month: number, day = 15) => new Date(year, month - 1, day, 12).getTime();

/** A ledger over files kept in memory. */
const ledgerOver = (files: Map<string, string>, now: number, maxBytes = 300) =>
  new AiLedgerFile({
    maxBytes,
    now: () => now,
    list: async () => [...files.keys()],
    readText: async (name) => files.get(name),
    appendText: async (name, text) => {
      files.set(name, (files.get(name) ?? "") + text);
    },
    size: async (name) => {
      if (!files.has(name)) throw new Error("ENOENT");

      return files.get(name)?.length ?? 0;
    },
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? "");
      files.delete(from);
    },
    remove: async (name) => {
      files.delete(name);
    },
  });

describe("the usage ledger file", () => {
  it("two rotations within a month keep every entry of the period", async () => {
    const files = new Map<string, string>();
    const now = at(2026, 12);
    const ledger = ledgerOver(files, now);

    await Promise.all(Array.from({ length: 12 }, (_, index) => ledger.append(entry(now + index))));

    // Several parts, none removed
    expect([...files.keys()].filter((name) => name.startsWith("ledger-2026-12")).length).toBeGreaterThan(2);
    expect((await ledger.all()).map((each) => each.time)).toEqual(
      Array.from({ length: 12 }, (_, index) => now + index),
    );
    expect((await ledger.load(now + 10)).map((each) => each.time)).toEqual([now + 10, now + 11]);
  });

  it("load reads the previous month's parts when the period started there", async () => {
    const files = new Map<string, string>();
    const november = at(2026, 11, 20);
    const december = at(2026, 12, 3);

    files.set("ledger-2026-11.1.jsonl", `${JSON.stringify(entry(november))}\n`);
    files.set("ledger-2026-11.jsonl", `${JSON.stringify(entry(november + 1))}\n`);
    files.set("ledger-2026-10.jsonl", `${JSON.stringify(entry(at(2026, 10, 2)))}\n`);

    const ledger = ledgerOver(files, december);

    await ledger.append(entry(december));

    expect((await ledger.load(november)).map((each) => each.time)).toEqual([november, november + 1, december]);
    expect((await ledger.load(december)).map((each) => each.time)).toEqual([december]);
  });

  it("legacy files still read, and are removed once older than 13 months", async () => {
    const files = new Map<string, string>();
    const now = at(2026, 12);

    files.set("ledger.1.jsonl", `${JSON.stringify(entry(at(2026, 10)))}\n`);
    files.set("ledger.jsonl", `${JSON.stringify(entry(at(2026, 11)))}\n`);

    const ledger = ledgerOver(files, now);

    expect((await ledger.load(at(2026, 10, 1))).map((each) => each.time)).toEqual([at(2026, 10), at(2026, 11)]);

    await ledger.append(entry(now));
    expect(files.has("ledger.jsonl")).toBe(true);

    const later = ledgerOver(files, at(2028, 2));

    await later.append(entry(at(2028, 2)));
    expect(files.has("ledger.jsonl")).toBe(false);
    expect(files.has("ledger.1.jsonl")).toBe(false);
  });

  it("a month over 13 months old is removed on the first write of a month", async () => {
    const files = new Map<string, string>();
    const now = at(2026, 12);

    files.set("ledger-2025-10.jsonl", "x\n");
    files.set("ledger-2025-11.jsonl", "x\n");
    files.set("ledger-2025-11.2.jsonl", "x\n");

    await ledgerOver(files, now).append(entry(now));

    expect([...files.keys()].sort()).toEqual([
      "ledger-2025-11.2.jsonl",
      "ledger-2025-11.jsonl",
      "ledger-2026-12.jsonl",
    ]);
  });

  it("skips lines that are not entries", () => {
    expect(parseLedger(`${JSON.stringify(entry(1))}\nnot json\n{"time":"x"}\n`)).toHaveLength(1);
  });

  it("exports a cell that opens like a formula as text", () => {
    const rows = toLedgerCsv([
      entry(0, '=HYPERLINK("http://x","y")'),
      entry(0, "+cmd|' /C calc'!A0"),
      entry(0, "@SUM(1+1)"),
      entry(0, "-2+3"),
      entry(0, "a\rb"),
    ]).split("\n");

    expect(rows[1]).toContain(`"\'=HYPERLINK(""http://x"",""y"")"`);
    expect(rows[2]).toMatch(/,'\+cmd\|' \/C calc'!A0$/);
    expect(rows[3]).toMatch(/,'@SUM\(1\+1\)$/);
    expect(rows[4]).toMatch(/,'-2\+3$/);
    // a carriage return is quoted too, so it cannot end the row
    expect(toLedgerCsv([entry(0, "a\rb")])).toContain('"a\rb"');
  });

  it("exports CSV with a header, quoting what needs it", () => {
    expect(toLedgerCsv([entry(0, 'said "stop"')]).split("\n")).toEqual([
      "time,source,kind,model,feature,work,cluster,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,cost,plan_share,event,note",
      '1970-01-01T00:00:00.000Z,claude,subscription,haiku,Check model,background,"kwok, perf",10,2,100,0,0.000100,reported,five_hour=1.00%,,"said ""stop"""',
      "",
    ]);
  });
});
