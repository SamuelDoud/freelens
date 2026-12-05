/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { InlineChange } from "./inline-change";

import type { ChangePipeline, ChangeRequest, PreparedChange } from "./change-pipeline";

const request = { action: "scale", summary: "Scale web" } as unknown as ChangeRequest;

const prepared = (changes: Partial<PreparedChange> = {}) =>
  ({
    id: "r1",
    request,
    owners: [],
    locks: [],
    dryRun: { result: "allowed" },
    diff: "",
    ...changes,
  }) as PreparedChange;

const lock = { holderIdentity: "alex on desk" } as PreparedChange["locks"][number];

const changeWith = (next: PreparedChange) => {
  const pipeline = {
    prepare: vi.fn(async () => next),
    commit: vi.fn(async () => ({ outcome: { result: "succeeded" } })),
  };

  return { pipeline, change: new InlineChange(() => pipeline as unknown as ChangePipeline) };
};

describe("an inline change", () => {
  it("commit before the preview was shown does not make a locked change", async () => {
    const { pipeline, change } = changeWith(prepared({ locks: [lock] }));

    change.set(request);

    expect(await change.commit()).toBeUndefined();
    expect(pipeline.commit).not.toHaveBeenCalled();
    expect(change.needsSay).toBe(true);
    change.cancel();
  });

  it("commit before the preview was shown does not make a change whose locks could not be read", async () => {
    const { pipeline, change } = changeWith(prepared({ locksUnknown: "forbidden" }));

    change.set(request);

    expect(await change.commit()).toBeUndefined();
    expect(pipeline.commit).not.toHaveBeenCalled();
    change.cancel();
  });

  it("commit after 'Scale anyway' makes it", async () => {
    const { pipeline, change } = changeWith(prepared({ locks: [lock] }));

    change.set(request);
    await change.commit();

    expect(change.prepared?.locks).toHaveLength(1);
    expect(await change.commit()).toBeDefined();
    expect(pipeline.commit).toHaveBeenCalledTimes(1);
    change.cancel();
  });

  it("makes a change with nothing to say at once", async () => {
    const { pipeline, change } = changeWith(prepared());

    change.set(request);

    expect(await change.commit()).toBeDefined();
    expect(pipeline.commit).toHaveBeenCalledTimes(1);
    change.cancel();
  });
});
