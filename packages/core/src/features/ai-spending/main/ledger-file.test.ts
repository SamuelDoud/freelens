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

describe("the usage ledger file", () => {
  it("rotates to one older file past its size, and reads both back", async () => {
    const files = new Map<string, string>();
    const ledger = new AiLedgerFile({
      file: "ledger.jsonl",
      previousFile: "ledger.1.jsonl",
      maxBytes: 300,
      readText: async (path) => files.get(path),
      appendText: async (path, text) => {
        files.set(path, (files.get(path) ?? "") + text);
      },
      size: async (path) => (files.get(path) ?? "").length,
      rename: async (from, to) => {
        files.set(to, files.get(from) ?? "");
        files.delete(from);
      },
    });

    await Promise.all([1, 2, 3, 4, 5].map((time) => ledger.append(entry(time))));

    expect(files.has("ledger.1.jsonl")).toBe(true);
    expect((await ledger.all()).map((each) => each.time).slice(-2)).toEqual([4, 5]);
    expect((await ledger.load(4)).map((each) => each.time)).toEqual([4, 5]);
  });

  it("skips lines that are not entries", () => {
    expect(parseLedger(`${JSON.stringify(entry(1))}\nnot json\n{"time":"x"}\n`)).toHaveLength(1);
  });

  it("exports CSV with a header, quoting what needs it", () => {
    expect(toLedgerCsv([entry(0, 'said "stop"')]).split("\n")).toEqual([
      "time,source,kind,model,feature,work,cluster,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,cost,plan_share,event,note",
      '1970-01-01T00:00:00.000Z,claude,subscription,haiku,Check model,background,"kwok, perf",10,2,100,0,0.000100,reported,five_hour=1.00%,,"said ""stop"""',
      "",
    ]);
  });
});
