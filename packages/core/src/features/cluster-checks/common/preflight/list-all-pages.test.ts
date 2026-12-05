/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { listAllPages, maxListedObjects, truncationNote } from "./list-all-pages";

/** A list of `total` objects in pages of 500, as the API server answers it. */
const pagesOf = (total: number) => async (token: string) => {
  const from = Number(token || 0);
  const to = Math.min(from + 500, total);

  return {
    items: Array.from({ length: to - from }, (_, index) => ({ n: from + index })),
    metadata: to < total ? { continue: String(to) } : {},
  };
};

describe("listAllPages", () => {
  it("reads a list that fits, without saying it was cut", async () => {
    const listed = await listAllPages(pagesOf(1200));

    expect(listed.items).toHaveLength(1200);
    expect(listed.truncated).toBe(false);
  });

  it("11 pages of 500 produce the note: the first 5,000 are read, and it says so", async () => {
    const listed = await listAllPages(pagesOf(5500));

    expect(listed.items).toHaveLength(maxListedObjects);
    expect(listed.truncated).toBe(true);
    expect(truncationNote("APIServices", listed.items.length)).toBe(
      "Read the first 5,000 APIServices: the rest were not checked.",
    );
  });

  it("does not call a list that is exactly the bound cut", async () => {
    expect((await listAllPages(pagesOf(5000))).truncated).toBe(false);
  });
});
