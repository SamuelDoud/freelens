/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  byNewestFirst,
  matchesChangeRecordFilter,
  readChangeRecord,
  recordIsAbout,
  truncateDiff,
} from "./change-record";
import { testRecord } from "./test-records";

describe("change records", () => {
  it("reads a record back as it was written", () => {
    const record = testRecord({ via: { kind: "agent", provider: "claude", model: "opus", chatId: "c1" } });

    expect(readChangeRecord(JSON.parse(JSON.stringify(record)))).toEqual({
      ...record,
      approvedBy: undefined,
      approvedAt: undefined,
      approval: undefined,
    });
  });

  it("refuses what is not a record, and fills in what an older writer left out", () => {
    expect(readChangeRecord({ id: "x" })).toBeUndefined();
    expect(readChangeRecord("text")).toBeUndefined();
    expect(
      readChangeRecord({
        id: "x",
        actor: { username: "a" },
        target: { kind: "Pod", name: "p" },
        outcome: { result: "?" },
      }),
    ).toMatchObject({ dryRun: { result: "skipped" }, outcome: { result: "failed" }, via: { kind: "user" } });
  });

  it("matches an object by uid, or by kind, namespace and name", () => {
    const record = testRecord();

    expect(recordIsAbout(record, { kind: "Deployment", namespace: "shop", name: "web", uid: "uid-web" })).toBe(true);
    expect(recordIsAbout(record, { kind: "Deployment", namespace: "shop", name: "web", uid: "other" })).toBe(false);
    expect(
      recordIsAbout(
        { ...record, target: { ...record.target, uid: undefined } },
        { kind: "Deployment", namespace: "shop", name: "web" },
      ),
    ).toBe(true);
  });

  it("filters by agent, kind, namespace, outcome and text", () => {
    const agent = testRecord({ via: { kind: "agent", provider: "codex" } });

    expect(matchesChangeRecordFilter(agent, { via: "agent", kind: "Deployment", namespaces: ["shop", "other"] })).toBe(
      true,
    );
    expect(matchesChangeRecordFilter(agent, { via: "user" })).toBe(false);
    expect(matchesChangeRecordFilter(agent, { outcome: "failed" })).toBe(false);
    expect(matchesChangeRecordFilter(agent, { text: "CODEX" })).toBe(true);
  });

  it("sorts newest first", () => {
    const older = testRecord({ id: "a", startedAt: "2026-01-01T00:00:00.000Z" });
    const newer = testRecord({ id: "b", startedAt: "2026-01-02T00:00:00.000Z" });

    expect([older, newer].sort(byNewestFirst).map((record) => record.id)).toEqual(["b", "a"]);
  });

  it("cuts a long diff at a line, and says so", () => {
    const diff = Array.from({ length: 100 }, (_, index) => `+line ${index}`).join("\n");
    const cut = truncateDiff(diff, 50);

    expect(cut.split("\n")[0]).toBe("+line 0");
    expect(cut).toMatch(/more characters of the diff not recorded/);
    expect(cut.length).toBeLessThan(diff.length);
  });
});
