/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { isCheckFileName } from "../common/local-checks-channels";
import { localChecksHandlers } from "./local-checks-handlers";

const fakeFolder = () => {
  const files = new Map<string, string>([
    ["/data/checks/a.yaml", "a"],
    ["/data/checks/notes.txt", "n"],
    ["/data/checks/b.yml", "b"],
  ]);
  const opened: string[] = [];
  const handlers = localChecksHandlers({
    directory: "/data/checks",
    join: (...parts) => parts.join("/"),
    ensureDirectory: async () => {},
    readDirectory: async (path) =>
      [...files.keys()].filter((file) => file.startsWith(`${path}/`)).map((file) => file.slice(path.length + 1)),
    readFile: async (path) => files.get(path) ?? "",
    writeFile: async (path, text) => void files.set(path, text),
    remove: async (path) => void files.delete(path),
    openPath: async (path) => opened.push(path),
  });

  return { files, opened, handlers };
};

describe("the checks folder", () => {
  it("lists the YAML files, in order, with their text", async () => {
    const { handlers } = fakeFolder();

    expect(await handlers.list()).toEqual({
      directory: "/data/checks",
      files: [
        { file: "a.yaml", text: "a" },
        { file: "b.yml", text: "b" },
      ],
    });
  });

  it("saves and deletes a file in the folder", async () => {
    const { files, handlers } = fakeFolder();

    await handlers.save({ file: "new-check.yaml", text: "x" });
    await handlers.delete({ file: "a.yaml" });

    expect(files.get("/data/checks/new-check.yaml")).toBe("x");
    expect(files.has("/data/checks/a.yaml")).toBe(false);
  });

  it.each(["../escape.yaml", "sub/dir.yaml", "/etc/passwd.yaml", "no-extension", ".hidden.yaml", "a..yaml"])(
    "refuses the name %j",
    async (file) => {
      const { files, handlers } = fakeFolder();
      const before = new Map(files);

      expect(isCheckFileName(file)).toBe(false);
      await expect(handlers.save({ file, text: "x" })).rejects.toThrow(/Not a name of a checks file/);
      await expect(handlers.delete({ file })).rejects.toThrow(/Not a name of a checks file/);
      expect(files).toEqual(before);
    },
  );

  it("opens the folder", async () => {
    const { opened, handlers } = fakeFolder();

    await handlers.open();

    expect(opened).toEqual(["/data/checks"]);
  });
});
