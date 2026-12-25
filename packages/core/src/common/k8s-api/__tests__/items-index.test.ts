/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { autorun, observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createItemsIndex } from "../items-index";

import type { IObservableArray } from "mobx";
import type { Mock } from "vitest";

describe("createItemsIndex", () => {
  let items: IObservableArray<string>;
  let build: Mock<(items: readonly string[]) => Set<string>>;
  let index: { get: () => Set<string> };

  beforeEach(() => {
    items = observable.array(["a"], { deep: false });
    build = vi.fn((items) => new Set(items));
    index = createItemsIndex(() => items, build);
  });

  it("builds the index at the first lookup, and once for all lookups until the items change", () => {
    expect(build).not.toHaveBeenCalled();

    index.get();
    index.get();
    expect(build).toHaveBeenCalledTimes(1);

    items.push("b");
    expect([...index.get()]).toEqual(["a", "b"]);
    index.get();
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("does not build the index for a change that no lookup follows", () => {
    index.get();
    items.push("b");
    items.push("c");

    expect(build).toHaveBeenCalledTimes(1);
  });

  it("follows the changes of an action that is still running", () => {
    index.get();

    runInAction(() => {
      items.push("b");
      expect([...index.get()]).toEqual(["a", "b"]);

      items.remove("a");
      expect([...index.get()]).toEqual(["b"]);
    });

    expect([...index.get()]).toEqual(["b"]);
  });

  it("notifies a reaction that looks something up, and builds the index once for it and the lookups outside", () => {
    const seen: string[][] = [];
    const dispose = autorun(() => seen.push([...index.get()]));

    index.get();
    items.push("b");
    index.get();
    dispose();
    index.get();

    expect(seen).toEqual([["a"], ["a", "b"]]);
    expect(build).toHaveBeenCalledTimes(2);
  });
});
