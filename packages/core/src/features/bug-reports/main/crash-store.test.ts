/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { CrashStore, foldWindowMs, maxCrashes } from "./crash-store";

const setUp = (initial?: string) => {
  let now = Date.parse("2026-12-10T12:00:00Z");
  let file = initial;
  let ids = 0;
  const store = new CrashStore({
    read: async () => file,
    write: async (text) => {
      file = text;
    },
    now: () => now,
    newId: () => `c${++ids}`,
  });

  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
    file: () => file,
  };
};

describe("CrashStore", () => {
  it("records a crash once, and folds repeats within the window into a count", async () => {
    const { store, advance, file } = setUp();

    expect((await store.record({ process: "gpu", reason: "crashed", exitCode: 1 })).isNew).toBe(true);
    advance(60_000);

    const repeat = await store.record({ process: "gpu", reason: "crashed", exitCode: 1 });

    expect(repeat).toMatchObject({ isNew: false, crash: { id: "c1", count: 2 } });
    advance(foldWindowMs + 1);
    expect((await store.record({ process: "gpu", reason: "crashed", exitCode: 1 })).isNew).toBe(true);
    expect(JSON.parse(file() ?? "[]")).toHaveLength(2);
  });

  it("does not fold into a crash the user already answered", async () => {
    const { store } = setUp();
    const { crash } = await store.record({ process: "window", reason: "oom", exitCode: -1 });

    await store.setStatus(crash.id, "dismissed");
    expect((await store.record({ process: "window", reason: "oom", exitCode: -1 })).isNew).toBe(true);
  });

  it("counts cluster frames that go with their window as the window's crash", async () => {
    const { store, advance } = setUp();

    await store.record({ process: "window", reason: "crashed", exitCode: 11 });
    advance(2000);
    expect(await store.record({ process: "cluster-frame", reason: "unknown", exitCode: null })).toMatchObject({
      isNew: false,
      crash: { process: "window" },
    });
  });

  it("offers each new crash once", async () => {
    const { store } = setUp();

    await store.record({ process: "app", reason: "unknown", exitCode: null, log: ["a"] });
    expect((await store.takeNew()).map((crash) => crash.log)).toEqual([["a"]]);
    expect(await store.takeNew()).toEqual([]);
  });

  it("keeps a bounded number of crashes, and reads back what it wrote", async () => {
    const { store, advance, file } = setUp();

    for (let index = 0; index < maxCrashes + 5; index++) {
      advance(foldWindowMs + 1);
      await store.record({ process: "gpu", reason: "crashed", exitCode: index });
    }

    const reopened = setUp(file()).store;

    expect(await reopened.get("c1")).toBeUndefined();
    expect(await reopened.get(`c${maxCrashes + 5}`)).toMatchObject({ exitCode: maxCrashes + 4 });
  });

  it("starts empty from a file it cannot read", async () => {
    const { store } = setUp("not json");

    expect(await store.takeNew()).toEqual([]);
  });

  it("keeps the last few survived exceptions in memory", () => {
    const { store } = setUp();

    for (let index = 0; index < 8; index++) {
      store.addRecentError(`Error ${index}`);
    }
    expect(store.recentErrors).toEqual(["Error 3", "Error 4", "Error 5", "Error 6", "Error 7"]);
  });
});
