/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { testRecord } from "../common/test-records";
import { changeLogHandlers } from "./change-log-handlers";
import { genesisHash, hashLine, nextPrevHash, verifyChangeLog } from "./log-chain";

const fakeLog = (initial = "") => {
  const files = new Map<string, string>([["/d/abc.jsonl", initial]]);
  const handlers = changeLogHandlers({
    directory: "/d",
    join: (...parts) => parts.join("/"),
    ensureDirectory: async () => {},
    appendFile: async (path, text) => {
      // A slow disk: appends started together must still be written in order.
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
      files.set(path, (files.get(path) ?? "") + text);
    },
    readTail: async (path, maxBytes) => (files.get(path) ?? "").slice(-maxBytes),
    writeFile: async () => {},
    chooseSaveFile: async () => undefined,
    freelensVersion: "x",
  });

  return { files, handlers, text: () => files.get("/d/abc.jsonl") ?? "" };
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

  it("does not check the line a partial text starts in, nor the one after it", async () => {
    const { lines } = await (async () => {
      const log = fakeLog();

      for (const id of ["a", "b", "c", "d"]) {
        await append(log.handlers, id);
      }

      return { lines: log.text().trim().split("\n") };
    })();
    const cutText = `${lines[1].slice(20)}\n${lines.slice(2).join("\n")}`;

    expect(verifyChangeLog(cutText, { partial: true })).toMatchObject({ intact: true, chained: 2 });
    expect(verifyChangeLog(cutText).intact).toBe(false);
  });

  it("is genesis for an empty log", () => {
    expect(nextPrevHash("")).toBe(genesisHash);
    expect(nextPrevHash("\n\n")).toBe(genesisHash);
  });
});
