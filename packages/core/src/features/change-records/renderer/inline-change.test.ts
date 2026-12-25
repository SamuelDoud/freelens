/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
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
    commit: vi.fn(async (): Promise<unknown> => ({ outcome: { result: "succeeded" } })),
  };

  const notifyMadeAnyway = vi.fn();

  return {
    pipeline,
    notifyMadeAnyway,
    change: new InlineChange(() => pipeline as unknown as ChangePipeline, notifyMadeAnyway),
  };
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

  describe("while it is prepared on commit, after its preview failed", () => {
    const failedPreview = async () => {
      vi.useFakeTimers();

      const { pipeline, change } = changeWith(prepared());
      let finishPreparing = (_: PreparedChange) => {};

      pipeline.prepare.mockRejectedValueOnce(new Error("no connection"));
      change.set(request);
      await vi.advanceTimersByTimeAsync(1000);
      expect(change.error).toBe("no connection");
      pipeline.prepare.mockImplementationOnce(() => new Promise((resolve) => (finishPreparing = resolve)));

      const committed = change.commit();

      return { pipeline, change, committed, finishPreparing: () => finishPreparing(prepared()) };
    };

    afterEach(() => {
      vi.useRealTimers();
    });

    it("is not made when the user cancels", async () => {
      const { pipeline, change, committed, finishPreparing } = await failedPreview();

      change.cancel();
      finishPreparing();

      expect(await committed).toBeUndefined();
      expect(pipeline.commit).not.toHaveBeenCalled();
      expect(change.committing).toBe(false);
    });

    it("is not made when the user chooses another change", async () => {
      const { pipeline, change, committed, finishPreparing } = await failedPreview();

      change.set({ ...request, summary: "Scale web to 0" });
      finishPreparing();

      expect(await committed).toBeUndefined();
      expect(pipeline.commit).not.toHaveBeenCalled();
      change.cancel();
    });

    it("is made when the user waits", async () => {
      const { pipeline, committed, finishPreparing } = await failedPreview();

      finishPreparing();

      expect(await committed).toBeDefined();
      expect(pipeline.commit).toHaveBeenCalledTimes(1);
    });
  });

  it("is not made again after a conflict when the user cancelled in the meantime", async () => {
    const { pipeline, change } = changeWith(prepared());

    pipeline.commit.mockImplementationOnce(async () => {
      change.cancel();

      return { outcome: { result: "conflict" }, conflict: new Error("conflict") };
    });
    change.set(request);

    expect(await change.commit()).toBeUndefined();
    expect(pipeline.commit).toHaveBeenCalledTimes(1);
  });

  it("says so when the write had been sent before the user cancelled, and leaves the dialog alone", async () => {
    const { pipeline, change, notifyMadeAnyway } = changeWith(prepared());

    pipeline.commit.mockImplementationOnce(async () => {
      change.cancel();

      return { outcome: { result: "succeeded" } };
    });
    change.set(request);

    // No result: the dialog may show another object by now, and is not closed.
    expect(await change.commit()).toBeUndefined();
    expect(notifyMadeAnyway).toHaveBeenCalledExactlyOnceWith("Scale web");
  });

  it("says nothing of a change that was cancelled in time, and lets the pipeline ask whether it was", async () => {
    const { pipeline, change, notifyMadeAnyway } = changeWith(prepared());

    pipeline.commit.mockImplementationOnce((async (_: unknown, __: unknown, isCancelled: () => boolean) => {
      const before = isCancelled();

      change.cancel();

      return { outcome: { result: !before && isCancelled() ? "cancelled" : "succeeded" } };
    }) as never);
    change.set(request);

    expect(await change.commit()).toBeUndefined();
    expect(notifyMadeAnyway).not.toHaveBeenCalled();
  });
});
