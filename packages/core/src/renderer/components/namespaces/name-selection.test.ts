/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { NameSelection } from "./name-selection";

import type { NameSelectionOptions } from "./name-selection";

const selectionOf = (options?: NameSelectionOptions, initial: string[] = []) => {
  let stored = initial;
  const selection = new NameSelection(
    { get: () => stored, set: (next) => (stored = next) },
    () => ["a", "b", "c", "d"],
    options,
  );

  return { selection, stored: () => stored };
};

describe("NameSelection", () => {
  it("selects all of them when nothing is selected, and one when it is picked", () => {
    const { selection } = selectionOf();

    expect(selection.areAllSelectedImplicitly).toBe(true);

    selection.selectSingle("b");

    expect(selection.contextNames).toEqual(["b"]);
    expect(selection.areAllSelectedImplicitly).toBe(false);
  });

  it("selects none when nothing is selected, if told so", () => {
    const { selection } = selectionOf({ emptyMeansAll: false });

    expect(selection.areAllSelectedImplicitly).toBe(false);
    expect(selection.contextNames).toEqual([]);
  });

  it("adds a picked name and takes it away when picked again, if additive", () => {
    const { selection, stored } = selectionOf({ emptyMeansAll: false, additive: true });

    selection.selectSingle("a");
    selection.selectSingle("c");

    expect(stored()).toEqual(["a", "c"]);

    selection.selectSingle("a");

    expect(stored()).toEqual(["c"]);
  });

  it("does not add past the most it allows", () => {
    const { selection, stored } = selectionOf({ emptyMeansAll: false, additive: true, max: 2 }, ["a", "b"]);

    selection.selectSingle("c");

    expect(stored()).toEqual(["a", "b"]);

    selection.selectSingle("a");
    selection.selectSingle("c");

    expect(stored()).toEqual(["b", "c"]);
  });
});
