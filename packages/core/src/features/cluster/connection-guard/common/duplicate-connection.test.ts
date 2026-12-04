/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { duplicatesAmong, fingerprintOf, isKnownFingerprint } from "./duplicate-connection";

describe("duplicatesAmong", () => {
  const fingerprints: Record<string, { cluster: string; user: string } | undefined> = {
    alpha: { cluster: "uid:1", user: "review:admin" },
    beta: { cluster: "uid:1", user: "review:admin" },
    viewer: { cluster: "uid:1", user: "review:viewer" },
    other: { cluster: "uid:2", user: "review:admin" },
    unseen: undefined,
  };

  it("names each entry that is the same cluster and user as an earlier one, with that one", () => {
    expect(duplicatesAmong(["alpha", "beta", "viewer", "other", "unseen"], (id) => fingerprints[id])).toEqual(
      new Map([["beta", "alpha"]]),
    );
  });

  it("goes by the order of the list", () => {
    expect(duplicatesAmong(["beta", "alpha"], (id) => fingerprints[id])).toEqual(new Map([["alpha", "beta"]]));
  });
});

describe("fingerprintOf", () => {
  it("reads the fingerprint a cluster's metadata keeps", () => {
    expect(fingerprintOf({ connectionFingerprint: { cluster: "uid:1", user: "review:a" } })).toEqual({
      cluster: "uid:1",
      user: "review:a",
    });
    expect(fingerprintOf({ connectionFingerprint: "junk" })).toBeUndefined();
    expect(fingerprintOf({})).toBeUndefined();
  });
});

describe("isKnownFingerprint", () => {
  it("is false for a fingerprint made up for want of an answer", () => {
    expect(isKnownFingerprint({ cluster: "uid:1", user: "review:a" })).toBe(true);
    expect(isKnownFingerprint({ cluster: "unknown:x", user: "review:a" })).toBe(false);
  });
});
