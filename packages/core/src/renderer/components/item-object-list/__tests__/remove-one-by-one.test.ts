/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeNotMadeError } from "../../../../features/change-records/common/change-not-made-error";
import { getDiForUnitTesting } from "../../../getDiForUnitTesting";
import removeOneByOneInjectable, { describeCancelledRemoval } from "../remove-one-by-one.injectable";

import type { RemovalResult, RemoveOneByOne } from "../remove-one-by-one.injectable";

describe("the removal of the selected items", () => {
  let removeOneByOne: RemoveOneByOne;
  let showInfo: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const di = getDiForUnitTesting();

    showInfo = vi.fn();
    di.override(showInfoNotificationInjectable, () => showInfo as never);
    removeOneByOne = di.inject(removeOneByOneInjectable);
  });

  it("removes every item, and says nothing", async () => {
    const remove = vi.fn(async (): Promise<RemovalResult> => "removed");

    await removeOneByOne(["a", "b"], remove, new AbortController().signal);

    expect(remove.mock.calls).toEqual([["a"], ["b"]]);
    expect(showInfo).not.toHaveBeenCalled();
  });

  it("stops before the next item once it is cancelled, and says how many were deleted", async () => {
    const cancellation = new AbortController();
    const remove = vi.fn(async (item: string): Promise<RemovalResult> => {
      if (item === "b") cancellation.abort();

      return "removed";
    });

    await removeOneByOne(["a", "b", "c", "d"], remove, cancellation.signal);

    expect(remove.mock.calls).toEqual([["a"], ["b"]]);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      "Cancelled. 2 of 4 items were already removed. The other 2 were not and are still selected.",
    );
  });

  it.each([
    ["the result", async (): Promise<RemovalResult> => "cancelled"],
    [
      "an error",
      async (): Promise<RemovalResult> => {
        throw new ChangeNotMadeError("Cancelled before it was made", "cancelled");
      },
    ],
  ])("stops when the user says no to one of the items, known from %s", async (_, no) => {
    const remove = vi.fn((item: string) => (item === "b" ? no() : Promise.resolve<RemovalResult>("removed")));

    await removeOneByOne(["a", "b", "c"], remove);

    expect(remove).toHaveBeenCalledTimes(2);
    expect(showInfo).toHaveBeenCalledExactlyOnceWith(
      "Cancelled. 1 of 3 items was already removed. The other 2 were not and are still selected.",
    );
  });

  it.each([
    [0, 1, "Cancelled. The item was not removed and is still selected."],
    [1, 1, "Too late to cancel: the item was already removed."],
    [0, 8, "Cancelled. None of the 8 items was removed, and all are still selected."],
    [6, 30, "Cancelled. 6 of 30 items were already removed. The other 24 were not and are still selected."],
    [30, 30, "Too late to cancel: all the items were already removed."],
  ])("says what became of the items: %i of %i removed", (removed, total, text) => {
    expect(describeCancelledRemoval(removed, total)).toBe(text);
  });

  it("goes on after an item that fails, and throws its error at the end", async () => {
    const remove = vi.fn(async (item: string): Promise<RemovalResult> => {
      if (item === "a") throw new Error("a failed");

      return "removed";
    });

    await expect(removeOneByOne(["a", "b"], remove)).rejects.toThrow("a failed");
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
