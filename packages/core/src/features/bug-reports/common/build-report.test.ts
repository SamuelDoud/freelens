/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { buildReport, byteLength, capBytes } from "./build-report";
import { resolveReportsEndpoint } from "./endpoint";
import { reportLimits } from "./report";

import type { ReportInputs } from "./build-report";
import type { ComposeOptions, CrashSummary } from "./report";

const inputs = (overrides: Partial<ReportInputs> = {}): ReportInputs => ({
  app: {
    version: "2.11.0",
    electron: "41.2.0",
    chrome: "146.0",
    node: "24.11.1",
    os: "linux",
    osRelease: "6.14",
    arch: "x64",
  },
  features: { rowsService: true },
  recentErrors: [],
  mainLog: ["info: one", "info: acme-prod connected"],
  frameLog: ["info: frame"],
  identifiers: { clusterNames: ["acme-prod"], paths: [] },
  ...overrides,
});

const options = (overrides: Partial<ComposeOptions> = {}): ComposeOptions => ({
  description: "The list went white",
  email: "",
  includeLogs: true,
  includeCrash: true,
  hideIdentifiers: true,
  ...overrides,
});

const crash: CrashSummary = {
  id: "c1",
  process: "cluster-frame",
  reason: "unknown",
  exitCode: null,
  at: "2026-12-10T14:03:12.000Z",
  count: 2,
  clusterId: "abc",
  status: "offered",
};

describe("buildReport", () => {
  it("builds the body the receiver takes, redacted", () => {
    const { text, counts } = buildReport(inputs(), options());
    const body = JSON.parse(text);

    expect(body).toMatchObject({
      schema: 1,
      kind: "bug",
      source: "app",
      description: "The list went white",
      app: { version: "2.11.0", os: "linux" },
      features: { rowsService: true },
      logs: { main: ["info: one", "info: <cluster-1> connected"], frame: [] },
      redaction: { secrets: 0, identifiers: 1, truncatedLines: 0 },
    });
    expect(body.email).toBeUndefined();
    expect(body.crash).toBeUndefined();
    expect(counts.identifiers).toBe(1);
  });

  it("attaches a crash with its frame's log, and leaves it out when the user does", () => {
    const withCrash = JSON.parse(buildReport(inputs({ crash }), options({ crashId: "c1", description: "" })).text);

    expect(withCrash.kind).toBe("crash");
    expect(withCrash.crash).toEqual({
      process: "cluster-frame",
      reason: "unknown",
      exitCode: null,
      at: "2026-12-10T14:03:12.000Z",
      count: 2,
    });
    expect(withCrash.logs.frame).toEqual(["info: frame"]);

    const without = JSON.parse(buildReport(inputs({ crash }), options({ crashId: "c1", includeCrash: false })).text);

    expect(without.kind).toBe("bug");
    expect(without.crash).toBeUndefined();
  });

  it("sends the previous session's log for an app crash", () => {
    const appCrash: CrashSummary = { ...crash, process: "app", log: ["info: before the crash"] };
    const body = JSON.parse(buildReport(inputs({ crash: appCrash }), options()).text);

    expect(body.logs.main).toEqual(["info: before the crash"]);
  });

  it("sends no log lines and no recent errors when the user unticks them", () => {
    const body = JSON.parse(buildReport(inputs({ recentErrors: ["Error: x"] }), options({ includeLogs: false })).text);

    expect(body.logs).toBeUndefined();
    expect(body.recentErrors).toBeUndefined();
  });

  it("keeps the email the user typed", () => {
    expect(JSON.parse(buildReport(inputs(), options({ email: " me@example.org " })).text).email).toBe("me@example.org");
  });

  it("cuts long lines and drops the oldest lines to fit the size", () => {
    const line = "x".repeat(2000);
    const many = Array.from({ length: 400 }, (_, index) => `${index} ${"é".repeat(600)}`);
    const { text, counts } = buildReport(inputs({ mainLog: [line, ...many], frameLog: many }), options());
    const body = JSON.parse(text);

    expect(byteLength(text)).toBeLessThanOrEqual(reportLimits.bodyBytes);
    expect(body.logs.main.length).toBeLessThanOrEqual(reportLimits.logLines);
    expect(body.logs.main.every((entry: string) => byteLength(entry) <= reportLimits.logLineBytes)).toBe(true);
    expect(body.logs.main.at(-1)).toMatch(/^399 /);
    expect(counts.truncatedLines).toBe(body.redaction.truncatedLines);
  });
});

describe("capBytes", () => {
  it("cuts by bytes of UTF-8, never inside a character", () => {
    expect(capBytes("abc", 10)).toBe("abc");
    expect(capBytes("ééééé", 7)).toBe("éé…");
    expect(byteLength(capBytes("😀😀😀", 9))).toBeLessThanOrEqual(9);
    expect(capBytes("😀😀😀", 9)).toBe("😀…");
  });
});

describe("resolveReportsEndpoint", () => {
  it("takes HTTPS only, and plain HTTP to this machine only when a test asks for it", () => {
    expect(resolveReportsEndpoint("https://freelens.doud.sh/bug-reports/")).toBe(
      "https://freelens.doud.sh/bug-reports",
    );
    expect(resolveReportsEndpoint("https://x/bug-reports", "http://127.0.0.1:8080/bug-reports")).toBe(
      "http://127.0.0.1:8080/bug-reports",
    );
    expect(() => resolveReportsEndpoint("https://x", "http://example.org/bug-reports")).toThrow(/HTTPS only/);
    expect(() => resolveReportsEndpoint("http://127.0.0.1/bug-reports")).toThrow(/HTTPS only/);
  });
});
