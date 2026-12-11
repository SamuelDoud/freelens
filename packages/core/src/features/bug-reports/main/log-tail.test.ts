/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linesOfPreviousSession, readLastLines } from "./log-tail";

describe("readLastLines", () => {
  it("reads the last lines from the end of a file, dropping the one the read cut", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "log-tail-")), "lens.log");

    await writeFile(file, `${Array.from({ length: 1000 }, (_, index) => `line ${index}`).join("\n")}\n`);
    expect(await readLastLines(file, 3)).toEqual(["line 997", "line 998", "line 999"]);

    const fromEnd = await readLastLines(file, 1000, 30);

    expect(fromEnd.at(-1)).toBe("line 999");
    expect(fromEnd.every((line) => /^line \d+$/.test(line))).toBe(true);
  });

  it("reads nothing from a file that is not there", async () => {
    expect(await readLastLines("/nonexistent/lens.log", 10)).toEqual([]);
  });
});

describe("linesOfPreviousSession", () => {
  it("takes the lines before this session's banner, without the stores it loaded first", () => {
    const lines = [
      "info: [LENS-EXTENSIONS]: LOADING ...",
      "info: Starting v2.10.0 of Freelens...",
      "info: old work",
      "error: the last thing before the crash",
      "info: [LENS-EXTENSIONS]: LOADING ...",
      "info: [FREELENS-FAVORITES-STORE]: LOADED from /x/favorites.json",
      'debug: [USER-PREFERENCES]: fromStore() {"preferences":{}}',
      "info: Starting v2.11.0 of Freelens...",
      "info: new work",
    ];

    expect(linesOfPreviousSession(lines)).toEqual([
      "info: [LENS-EXTENSIONS]: LOADING ...",
      "info: Starting v2.10.0 of Freelens...",
      "info: old work",
      "error: the last thing before the crash",
    ]);
  });
});
