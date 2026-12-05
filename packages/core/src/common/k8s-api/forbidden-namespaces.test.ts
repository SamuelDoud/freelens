/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { createForbiddenNamespaces } from "./forbidden-namespaces";

describe("forbidden namespaces", () => {
  const pods = { group: "", apiName: "pods" };
  const deployments = { group: "apps", apiName: "deployments" };

  it("allows what it has not been told about", () => {
    expect(createForbiddenNamespaces().mayList(pods, "a")).toBe(true);
  });

  it("refuses a noted namespace for that resource only, until the TTL has passed", () => {
    let time = 0;
    const forbidden = createForbiddenNamespaces({ ttlMs: 1000, now: () => time });

    forbidden.note(pods, "a");

    expect(forbidden.mayList(pods, "a")).toBe(false);
    expect(forbidden.mayList(pods, "b")).toBe(true);
    expect(forbidden.mayList(deployments, "a")).toBe(true);

    time = 1000;

    expect(forbidden.mayList(pods, "a")).toBe(true);
  });

  it("forgets everything when cleared", () => {
    const forbidden = createForbiddenNamespaces();

    forbidden.note(pods, "a");
    forbidden.clear();

    expect(forbidden.mayList(pods, "a")).toBe(true);
  });
});
