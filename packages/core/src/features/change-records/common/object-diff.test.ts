/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { objectDiff, redactSecretPair, unifiedLineDiff } from "./object-diff";

const deployment = (replicas: number) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", resourceVersion: String(replicas), managedFields: [{ manager: "x" }] },
  spec: { replicas, template: { spec: { containers: [{ name: "web", image: "nginx" }] } } },
});

describe("object diffs", () => {
  it("shows the lines that change with their context", () => {
    expect(unifiedLineDiff(["a", "b", "c"], ["a", "x", "c"], 1)).toBe("@@ -1,3 +1,3 @@\n a\n-b\n+x\n c");
  });

  it("is empty when nothing changes", () => {
    expect(unifiedLineDiff(["a"], ["a"])).toBe("");
  });

  it("leaves out the fields every write changes", () => {
    const diff = objectDiff(deployment(2), deployment(3));

    expect(diff).toContain("-  replicas: 2");
    expect(diff).toContain("+  replicas: 3");
    expect(diff).not.toContain("resourceVersion");
    expect(diff).not.toContain("managedFields");
  });

  it("shows every line removed for a deletion and added for a creation", () => {
    expect(
      objectDiff(deployment(1), undefined)
        .split("\n")
        .slice(1)
        .every((line) => line.startsWith("-")),
    ).toBe(true);
    expect(
      objectDiff(undefined, deployment(1))
        .split("\n")
        .slice(1)
        .every((line) => line.startsWith("+")),
    ).toBe(true);
  });

  it("never shows a Secret's values, only which of them change", () => {
    const secret = (password: string) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: {
        name: "db",
        annotations: { "kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"${password}"}}` },
      },
      data: { password, user: "YWRtaW4=" },
    });
    const diff = objectDiff(secret("b2xk"), secret("bmV3"));

    expect(diff).not.toContain("b2xk");
    expect(diff).not.toContain("bmV3");
    expect(diff).not.toContain("YWRtaW4=");
    expect(diff).toContain("-  password: <redacted, old value>");
    expect(diff).toContain("+  password: <redacted, new value>");
    expect(diff).not.toMatch(/[-+] {2}user/);
  });

  it("redacts a Secret that is created or deleted", () => {
    const [before, after] = redactSecretPair(undefined, {
      apiVersion: "v1",
      kind: "Secret",
      data: { key: "c2VjcmV0" },
    });

    expect(before).toBeUndefined();
    expect(after?.data).toEqual({ key: "<redacted>" });
  });

  describe("of a very large object", () => {
    const numbered = (count: number, changeEvery: number, label: string) =>
      Array.from({ length: count }, (_, index) => (index % changeEvery === 0 ? `${label} ${index}` : `same ${index}`));

    it.each([2, 10])("is made, and cut with a note, when every %ith of 150,000 lines changed", (every) => {
      const started = performance.now();
      const diff = unifiedLineDiff(numbered(150_000, every, "old"), numbered(150_000, every, "new"));
      const lines = diff.split("\n");

      expect(performance.now() - started).toBeLessThan(1000);
      expect(lines.length).toBeLessThanOrEqual(5_001);
      expect(lines.at(-1)).toMatch(/^… \(the diff is cut: \d+ more changed lines\)$/);
    });

    it("is made when all of 150,000 lines are replaced", () => {
      const diff = unifiedLineDiff(numbered(150_000, 1, "old"), numbered(150_000, 1, "new"));

      expect(diff.split("\n")[0]).toMatch(/^@@ -1,\d+ \+1,\d+ @@$/);
      expect(diff).toContain("the diff is cut");
    });

    it("does not cut a diff that fits", () => {
      expect(unifiedLineDiff(numbered(100, 10, "old"), numbered(100, 10, "new"))).not.toContain("cut");
    });

    it("numbers the hunks as before after many of them", () => {
      const before = numbered(2000, 50, "old");
      const after = numbered(2000, 50, "new");
      const headers = unifiedLineDiff(before, after)
        .split("\n")
        .filter((line) => line.startsWith("@@"));

      expect(headers[0]).toBe("@@ -1,4 +1,4 @@");
      expect(headers[1]).toBe("@@ -48,7 +48,7 @@");
    });
  });
});
