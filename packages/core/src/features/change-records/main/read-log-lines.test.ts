/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLines, statFile } from "./read-log-lines";

describe("reading the lines of a log file", () => {
  let directory: string;
  let file: string;

  const linesFrom = async (fromByte = 0) => {
    const lines = [];

    for await (const line of readLines(file, fromByte)) lines.push(line);

    return lines;
  };

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "read-log-lines-"));
    file = path.join(directory, "log.jsonl");
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("yields each line with the offset after it, and the last unterminated one apart", async () => {
    writeFileSync(file, "ab\nécé\nlast");

    expect(await linesFrom()).toEqual([
      { text: "ab", end: 3, terminated: true },
      { text: "écé", end: 9, terminated: true },
      { text: "last", end: 13, terminated: false },
    ]);
  });

  it("goes on from an offset", async () => {
    writeFileSync(file, "ab\ncd\nef\n");

    expect(await linesFrom(3)).toEqual([
      { text: "cd", end: 6, terminated: true },
      { text: "ef", end: 9, terminated: true },
    ]);
  });

  it("reads a file larger than a chunk in bounded pieces", async () => {
    const line = "x".repeat(1000);

    writeFileSync(file, `${`${line}\n`.repeat(500)}`);

    const lines = await linesFrom();

    expect(lines).toHaveLength(500);
    expect(lines.at(-1)?.end).toBe(500 * 1001);
  });

  it("yields nothing for a file that is not there, and stats it as missing", async () => {
    expect(await linesFrom()).toEqual([]);
    expect(await statFile(file)).toBeUndefined();

    writeFileSync(file, "abc");

    expect(await statFile(file)).toMatchObject({ size: 3 });
  });
});
