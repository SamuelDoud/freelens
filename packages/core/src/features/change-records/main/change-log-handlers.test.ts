/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { isLogClusterId } from "../common/channels";
import { testRecord } from "../common/test-records";
import { changeLogHandlers, parseChangeLog } from "./change-log-handlers";
import { fakeLogFileReading } from "./test-utils/log-files";

const fakeLogs = ({ cancel = false } = {}) => {
  const files = new Map<string, string>();
  const handlers = changeLogHandlers({
    directory: "/data/change-records",
    join: (...parts) => parts.join("/"),
    ensureDirectory: async () => {},
    appendFile: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    ...fakeLogFileReading(files),
    writeFile: async (path, text) => void files.set(path, text),
    chooseSaveFile: async () => (cancel ? undefined : "/home/sam/changes.jsonl"),
    freelensVersion: "2.8.0",
  });

  return { files, handlers };
};

describe("the change logs", () => {
  it("appends a record as a line of the cluster's file", async () => {
    const { files, handlers } = fakeLogs();

    await handlers.append({ clusterId: "abc123", record: testRecord({ id: "a" }) });
    await handlers.append({ clusterId: "abc123", record: testRecord({ id: "b" }) });

    expect(files.get("/data/change-records/abc123.jsonl")?.trim().split("\n")).toHaveLength(2);
  });

  it("lists newest first", async () => {
    const { handlers } = fakeLogs();

    await handlers.append({ clusterId: "abc123", record: testRecord({ id: "a", startedAt: "2026-01-01T00:00:00Z" }) });
    await handlers.append({ clusterId: "abc123", record: testRecord({ id: "b", startedAt: "2026-01-03T00:00:00Z" }) });

    expect((await handlers.list({ clusterId: "abc123" })).map((record) => record.id)).toEqual(["b", "a"]);
    expect(await handlers.list({ clusterId: "never-used" })).toEqual([]);
  });

  it.each(["../secrets", "a/b", "..", "", "a\\b", "/etc/passwd", "x".repeat(200)])(
    "never reads or writes outside the folder for the cluster id %j",
    async (clusterId) => {
      const { files, handlers } = fakeLogs();

      expect(isLogClusterId(clusterId)).toBe(false);
      await expect(handlers.append({ clusterId, record: testRecord() })).rejects.toThrow(/Not a cluster id/);
      await expect(handlers.list({ clusterId })).rejects.toThrow(/Not a cluster id/);
      await expect(handlers.export({ clusterId, clusterName: "c", format: "jsonl" })).rejects.toThrow(
        /Not a cluster id/,
      );
      expect(files.size).toBe(0);
    },
  );

  it("refuses to append what is not a record", async () => {
    const { handlers } = fakeLogs();

    await expect(handlers.append({ clusterId: "abc", record: { id: 1 } as never })).rejects.toThrow(
      /Not a change record/,
    );
  });

  it("skips a line that is cut or not a record", () => {
    const text = `{"id":"cut-off","act\n${JSON.stringify(testRecord({ id: "kept" }))}\nnot json\n`;

    expect(parseChangeLog(text).map((record) => record.id)).toEqual(["kept"]);
  });

  it("exports the matching records, oldest first, to the file the user picks", async () => {
    const { files, handlers } = fakeLogs();

    await handlers.append({ clusterId: "abc", record: testRecord({ id: "a", startedAt: "2026-01-01T00:00:00Z" }) });
    await handlers.append({
      clusterId: "abc",
      record: testRecord({ id: "b", startedAt: "2026-01-02T00:00:00Z", via: { kind: "agent", provider: "claude" } }),
    });

    expect(await handlers.export({ clusterId: "abc", clusterName: "prod", format: "jsonl" })).toEqual({
      file: "/home/sam/changes.jsonl",
      count: 2,
    });
    expect(
      files
        .get("/home/sam/changes.jsonl")
        ?.trim()
        .split("\n")
        .map((line) => JSON.parse(line).id),
    ).toEqual(["a", "b"]);

    await handlers.export({ clusterId: "abc", clusterName: "prod", format: "otlp", filter: { via: "agent" } });

    const otlp = JSON.parse(files.get("/home/sam/changes.jsonl") ?? "");

    expect(otlp.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(1);
  });

  it("writes nothing when the user cancels the export", async () => {
    const { files, handlers } = fakeLogs({ cancel: true });

    await handlers.append({ clusterId: "abc", record: testRecord() });

    expect(await handlers.export({ clusterId: "abc", clusterName: "prod", format: "jsonl" })).toEqual({ count: 1 });
    expect(files.size).toBe(1);
  });
});
