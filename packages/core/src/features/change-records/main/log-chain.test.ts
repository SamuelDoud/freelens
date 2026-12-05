/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { testRecord } from "../common/test-records";
import { changeLogHandlers } from "./change-log-handlers";
import { genesisHash, hashLine, nextPrevHash, verifyChangeLog } from "./log-chain";
import { fakeLogFileReading } from "./test-utils/log-files";

const fakeLog = (initial = "") => {
  const files = new Map<string, string>([["/d/abc.jsonl", initial]]);
  const reading = fakeLogFileReading(files);
  const reads = reading.reads;
  const handlers = changeLogHandlers({
    directory: "/d",
    join: (...parts) => parts.join("/"),
    ensureDirectory: async () => {},
    appendFile: async (path, text) => {
      // A slow disk: appends started together must still be written in order.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
      files.set(path, (files.get(path) ?? "") + text);
    },
    readTail: reading.readTail,
    readLines: reading.readLines,
    statFile: reading.statFile,
    writeFile: async () => {},
    chooseSaveFile: async () => undefined,
    freelensVersion: "x",
  });

  return { files, handlers, reads, text: () => files.get("/d/abc.jsonl") ?? "" };
};

const append = (handlers: ReturnType<typeof fakeLog>["handlers"], id: string) =>
  handlers.append({ clusterId: "abc", record: testRecord({ id }) });

describe("the hash chain of a change log", () => {
  it("starts at genesis and names the hash of the line before in each record", async () => {
    const { handlers, text } = fakeLog();

    await append(handlers, "a");
    await append(handlers, "b");

    const [first, second] = text().trim().split("\n");

    expect(JSON.parse(first).prevHash).toBe(genesisHash);
    expect(JSON.parse(second).prevHash).toBe(hashLine(first));
    expect(await handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, chained: 2, unchained: 0 });
  });

  it("keeps the chain when appends arrive at once", async () => {
    const { handlers } = fakeLog();

    await Promise.all(["a", "b", "c", "d", "e"].map((id) => append(handlers, id)));

    expect(await handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, chained: 5 });
  });

  it("starts the chain at the end of a log written without hashes", async () => {
    const legacy = `${JSON.stringify(testRecord({ id: "old-1" }))}\n${JSON.stringify(testRecord({ id: "old-2" }))}\n`;
    const { handlers, text } = fakeLog(legacy);

    await append(handlers, "new");

    expect(JSON.parse(text().trim().split("\n")[2]).prevHash).toBe(hashLine(legacy.trim().split("\n")[1]));
    expect(await handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, chained: 1, unchained: 2 });
  });

  it("chains over a line that a crash cut", async () => {
    const { handlers } = fakeLog(`${JSON.stringify(testRecord({ id: "old" }))}\n{"id":"cut`);

    await append(handlers, "new");

    expect(await handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, chained: 1 });
  });

  it("counts a line cut after the chain began as incomplete, and stays intact after appends", async () => {
    const { handlers, text } = fakeLog();

    await append(handlers, "a");
    await append(handlers, "b");
    const whole = text();
    const cutAt = whole.lastIndexOf('{"');
    const cut = fakeLog(whole.slice(0, cutAt + 30));

    await append(cut.handlers, "c");
    await append(cut.handlers, "d");

    expect(await cut.handlers.verify({ clusterId: "abc" })).toMatchObject({
      intact: true,
      chained: 3,
      incomplete: 1,
    });
  });

  it("breaks at the next record when garbage took the place of a record", async () => {
    const log = fakeLog();

    for (const id of ["a", "b", "c", "d"]) {
      await append(log.handlers, id);
    }

    const lines = log.text().trim().split("\n");
    const report = verifyChangeLog([lines[0], "not json at all", lines[2], lines[3]].join("\n"));

    expect(report).toMatchObject({ intact: false, incomplete: 1 });
    expect(report.breaks.map((broken) => broken.id)).toEqual(["c"]);
  });

  describe("tampering", () => {
    const build = async () => {
      const log = fakeLog();

      for (const id of ["a", "b", "c", "d"]) {
        await append(log.handlers, id);
      }

      return { ...log, lines: log.text().trim().split("\n") };
    };

    it("is found where a record was edited: at the record after it", async () => {
      const { lines } = await build();
      const edited = [lines[0], lines[1].replace("Scale", "Rescale"), lines[2], lines[3]].join("\n");
      const report = verifyChangeLog(edited);

      expect(report.intact).toBe(false);
      expect(report.breaks.map((broken) => broken.id)).toEqual(["c"]);
    });

    it("is found where a record was removed", async () => {
      const { lines } = await build();
      const report = verifyChangeLog([lines[0], lines[2], lines[3]].join("\n"));

      expect(report.breaks.map((broken) => broken.id)).toEqual(["c"]);
    });

    it("is found where a record was inserted", async () => {
      const { lines } = await build();
      const forged = JSON.stringify(testRecord({ id: "forged" }));

      expect(verifyChangeLog([lines[0], forged, lines[1], lines[2]].join("\n")).breaks.map((b) => b.id)).toEqual([
        "forged",
        "b",
      ]);
    });

    it("is found where the first record was removed", async () => {
      const { lines } = await build();

      expect(verifyChangeLog(lines.slice(1).join("\n")).breaks.map((broken) => broken.id)).toEqual(["b"]);
    });

    it("is found where a record lost its hash", async () => {
      const { lines } = await build();
      const stripped = JSON.stringify({ ...JSON.parse(lines[2]), prevHash: undefined });

      expect(verifyChangeLog([lines[0], lines[1], stripped, lines[3]].join("\n")).breaks[0]).toMatchObject({
        id: "c",
        reason: expect.stringContaining("not chained"),
      });
    });

    it("is not found at the newest record, which only a later record vouches for", async () => {
      const { lines } = await build();

      expect(verifyChangeLog([...lines.slice(0, 3), lines[3].replace("Scale", "Rescale")].join("\n")).intact).toBe(
        true,
      );
    });
  });

  it("is genesis for an empty log", () => {
    expect(nextPrevHash("")).toBe(genesisHash);
    expect(nextPrevHash("\n\n")).toBe(genesisHash);
  });

  describe("a large log", () => {
    it("is checked whole: tampering before its last 16 MiB is found, at the file's line number", async () => {
      // Hashing a growing text per line would be quadratic: chain the lines by hand.
      const lines: string[] = [];
      const padding = "x".repeat(4000);
      let previous = genesisHash;

      for (let index = 0; index < 10_000; index++) {
        const line = JSON.stringify({ ...testRecord({ id: `r${index}` }), diff: padding, prevHash: previous });

        lines.push(line);
        previous = hashLine(line);
      }

      lines[100] = lines[100].replace("Scale", "Rescale");
      const files = new Map([["/d/abc.jsonl", `${lines.join("\n")}\n`]]);
      const { handlers } = fakeLog(files.get("/d/abc.jsonl"));

      expect(files.get("/d/abc.jsonl")!.length).toBeGreaterThan(40 * 1024 * 1024);

      const report = await handlers.verify({ clusterId: "abc" });

      expect(report.intact).toBe(false);
      expect(report.breaks).toEqual([expect.objectContaining({ id: "r101", line: 102 })]);
      expect(report.chained).toBe(10_000);
    });

    it("numbers lines as the file does, blank lines included", async () => {
      const built = fakeLog();

      for (const id of ["a", "b", "c", "d"]) {
        await append(built.handlers, id);
      }

      const lines = built.text().trim().split("\n");
      const tampered = [lines[0], "", lines[1].replace("Scale", "Rescale"), lines[2], lines[3]].join("\n");
      const { handlers } = fakeLog(`${tampered}\n`);

      expect((await handlers.verify({ clusterId: "abc" })).breaks).toEqual([
        expect.objectContaining({ id: "c", line: 4 }),
      ]);
    });
  });

  describe("verifying again after appends", () => {
    it("reads only the new lines when this process appended, and everything on request", async () => {
      const log = fakeLog();

      await append(log.handlers, "a");
      await append(log.handlers, "b");
      await log.handlers.verify({ clusterId: "abc" });
      const sizeBefore = Buffer.byteLength(log.text());

      await append(log.handlers, "c");
      log.reads.length = 0;

      expect(await log.handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, chained: 3 });
      expect(log.reads).toEqual([{ from: sizeBefore }]);

      log.reads.length = 0;
      await log.handlers.verify({ clusterId: "abc", fresh: true });

      expect(log.reads).toEqual([{ from: 0 }]);
    });

    it("reads everything when the file changed in a way this process did not write", async () => {
      const log = fakeLog();

      await append(log.handlers, "a");
      await append(log.handlers, "b");
      await log.handlers.verify({ clusterId: "abc" });
      log.files.set("/d/abc.jsonl", `${log.text()}${JSON.stringify(testRecord({ id: "forged" }))}\n`);
      log.reads.length = 0;

      const report = await log.handlers.verify({ clusterId: "abc" });

      expect(log.reads).toEqual([{ from: 0 }]);
      expect(report.breaks.map((broken) => broken.id)).toEqual(["forged"]);
    });

    it("goes on over a cut line that the next append completes", async () => {
      const log = fakeLog();

      await append(log.handlers, "a");
      log.files.set("/d/abc.jsonl", `${log.text()}{"id":"cut`);

      expect(await log.handlers.verify({ clusterId: "abc" })).toMatchObject({ intact: true, incomplete: 1 });

      await append(log.handlers, "b");

      expect(await log.handlers.verify({ clusterId: "abc" })).toMatchObject({
        intact: true,
        chained: 2,
        incomplete: 1,
      });
    });
  });
});
