/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { inflateGzipCapped, TooLargeWhenUnpackedError } from "./inflate-gzip-capped";

const MiB = 1024 * 1024;

describe("inflateGzipCapped", () => {
  it("unpacks what is within the cap", async () => {
    expect(await inflateGzipCapped(gzipSync(Buffer.from('{"a":1}')), MiB)).toBe('{"a":1}');
  });

  it("rejects a 64 MiB bomb over a 32 MiB cap without returning its text", async () => {
    const bomb = gzipSync(Buffer.alloc(64 * MiB, "a"));

    expect(bomb.byteLength).toBeLessThan(MiB);
    await expect(inflateGzipCapped(bomb, 32 * MiB)).rejects.toBeInstanceOf(TooLargeWhenUnpackedError);
  });

  it("stops between chunks once the signal has aborted", async () => {
    const bomb = gzipSync(Buffer.alloc(64 * MiB, "a"));
    let looks = 0;
    const signal = {
      get aborted() {
        return ++looks > 2;
      },
    };

    await expect(inflateGzipCapped(bomb, 1024 * MiB, signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(looks).toBe(3);
  });

  it("rejects data that is not gzip", async () => {
    await expect(inflateGzipCapped(Buffer.from("not gzip at all"), MiB)).rejects.toBeInstanceOf(Error);
  });
});
