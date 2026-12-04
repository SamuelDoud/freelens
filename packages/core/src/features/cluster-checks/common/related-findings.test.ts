/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { findingKey } from "./finding";
import { relatedFindings } from "./related-findings";

import type { Finding } from "./finding";

const finding = (uid: string, kind: string, name: string, namespace: string, owner?: Finding["owner"]): Finding => ({
  checkId: "c",
  severity: "warning",
  kind,
  name,
  namespace,
  uid,
  selfLink: `/${uid}`,
  message: "m",
  owner,
});

const findings = [
  finding("d1", "Deployment", "web", "shop"),
  finding("p1", "Pod", "web-abc", "shop", { kind: "Deployment", name: "web" }),
  finding("p2", "Pod", "api-def", "shop", { kind: "Deployment", name: "api" }),
  finding("p3", "Pod", "web-xyz", "other", { kind: "Deployment", name: "web" }),
];

describe("the findings of an object's details", () => {
  it("are a workload's own and those of what it owns, in its namespace", () => {
    expect(
      relatedFindings({ kind: "Deployment", name: "web", namespace: "shop", uid: "d1" }, findings).map((f) => f.uid),
    ).toEqual(["d1", "p1"]);
  });

  it("are a pod's own only", () => {
    expect(
      relatedFindings({ kind: "Pod", name: "web-abc", namespace: "shop", uid: "p1" }, findings).map((f) => f.uid),
    ).toEqual(["p1"]);
  });

  it("are everything in a namespace", () => {
    expect(relatedFindings({ kind: "Namespace", name: "shop", uid: "ns" }, findings).map((f) => f.uid)).toEqual([
      "d1",
      "p1",
      "p2",
    ]);
  });
});

describe("the key of a cleared finding", () => {
  it("changes with the evidence, so that a new occurrence shows again", () => {
    const first = { ...findings[1], evidence: "redis 2026-12-01T10:00:00Z" };

    expect(findingKey(first)).not.toBe(findingKey({ ...first, evidence: "redis 2026-12-03T08:00:00Z" }));
    expect(findingKey(first)).toBe(findingKey({ ...first, message: "killed 5 h ago" }));
  });
});
