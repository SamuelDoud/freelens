/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { SessionMarker } from "./session-marker";

const setUp = (initial: string | undefined, dumpWrittenAt?: number) => {
  let file = initial;
  const marker = new SessionMarker({
    read: async () => file,
    write: async (text) => {
      file = text;
    },
    removeSync: () => {
      file = undefined;
    },
    crashDumpSince: async (time) => dumpWrittenAt !== undefined && dumpWrittenAt >= time,
    now: () => 1000,
  });

  return { marker, file: () => file };
};

describe("SessionMarker", () => {
  it("finds nothing after a session that quit", async () => {
    const { marker, file } = setUp(undefined);

    expect(await marker.begin(42)).toBeUndefined();
    expect(JSON.parse(file() ?? "")).toEqual({ pid: 42, startedAt: 1000 });
    marker.end();
    expect(file()).toBeUndefined();
  });

  it("finds a session that did not quit, and whether it crashed or was killed", async () => {
    const previous = JSON.stringify({ pid: 7, startedAt: 500 });

    const killed = await setUp(previous).marker.begin(42);

    expect(killed).toMatchObject({ pid: 7, startedAt: 500 });
    expect(await killed?.crashedSince(0)).toBe(false);

    const crashed = await setUp(previous, 900).marker.begin(42);

    expect(await crashed?.crashedSince(0)).toBe(true);
    // A dump before the session's last recorded crash belongs to that crash
    expect(await crashed?.crashedSince(950)).toBe(false);
  });

  it("ignores a marker it cannot read", async () => {
    expect(await setUp("{").marker.begin(42)).toBeUndefined();
  });
});
