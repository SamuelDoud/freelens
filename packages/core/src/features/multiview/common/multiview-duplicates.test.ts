/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { leftOut, multiViewDuplicates } from "./multiview-duplicates";

const admin = { cluster: "uid:1", user: "review:admin" };
const viewer = { cluster: "uid:1", user: "review:viewer" };

describe("multiViewDuplicates", () => {
  it("uses the first of two clusters that are the same cluster and user, and leaves out the second", () => {
    const duplicates = multiViewDuplicates(
      ["alpha", "beta"],
      [
        { id: "alpha", connected: false, fingerprint: admin },
        { id: "beta", connected: false, fingerprint: admin },
      ],
    );

    expect(duplicates.inView).toEqual(new Map([["beta", "alpha"]]));
    expect(leftOut(duplicates)).toEqual(new Set(["beta"]));
  });

  it("uses the one connected already, which disconnects nothing", () => {
    const duplicates = multiViewDuplicates(
      ["alpha", "beta"],
      [
        { id: "alpha", connected: false, fingerprint: admin },
        { id: "beta", connected: true, fingerprint: admin },
      ],
    );

    expect(duplicates.inView).toEqual(new Map([["alpha", "beta"]]));
  });

  it("keeps the same cluster as another user", () => {
    const duplicates = multiViewDuplicates(
      ["alpha", "gamma"],
      [
        { id: "alpha", connected: true, fingerprint: admin },
        { id: "gamma", connected: false, fingerprint: viewer },
      ],
    );

    expect(leftOut(duplicates)).toEqual(new Set());
  });

  it("names the connected entry outside the multiview that a cluster of it duplicates", () => {
    const duplicates = multiViewDuplicates(
      ["alpha", "gamma"],
      [
        { id: "alpha", connected: false, fingerprint: admin },
        { id: "gamma", connected: true, fingerprint: viewer },
        { id: "beta", connected: true, fingerprint: admin },
      ],
    );

    expect(duplicates.elsewhere).toEqual(new Map([["alpha", "beta"]]));
    expect(leftOut(duplicates)).toEqual(new Set(["alpha"]));
  });

  it("knows nothing of a cluster that never connected", () => {
    const duplicates = multiViewDuplicates(
      ["alpha", "beta"],
      [
        { id: "alpha", connected: true, fingerprint: admin },
        { id: "beta", connected: false },
      ],
    );

    expect(leftOut(duplicates)).toEqual(new Set());
  });
});
