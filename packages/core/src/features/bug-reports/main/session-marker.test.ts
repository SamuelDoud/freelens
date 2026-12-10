/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { SessionMarker } from "./session-marker";

const setUp = (initial: string | undefined, crashDump = false) => {
  let file = initial;
  const marker = new SessionMarker({
    read: async () => file,
    write: async (text) => {
      file = text;
    },
    removeSync: () => {
      file = undefined;
    },
    crashDumpSince: async () => crashDump,
    now: () => 1000,
  });

  return { marker, file: () => file };
};

describe("SessionMarker", () => {
  it("finds nothing after a session that quit", async () => {
    const { marker, file } = setUp(undefined);

    expect(await marker.begin("2.11.0", 42)).toBeUndefined();
    expect(JSON.parse(file() ?? "")).toEqual({ version: "2.11.0", pid: 42, startedAt: 1000 });
    marker.end();
    expect(file()).toBeUndefined();
  });

  it("finds a session that did not quit, and whether it crashed or was killed", async () => {
    const previous = JSON.stringify({ version: "2.10.0", pid: 7, startedAt: 500 });

    expect(await setUp(previous).marker.begin("2.11.0", 42)).toEqual({
      version: "2.10.0",
      pid: 7,
      startedAt: 500,
      native: false,
    });
    expect(await setUp(previous, true).marker.begin("2.11.0", 42)).toMatchObject({ native: true });
  });

  it("ignores a marker it cannot read", async () => {
    expect(await setUp("{").marker.begin("2.11.0", 42)).toBeUndefined();
  });
});
