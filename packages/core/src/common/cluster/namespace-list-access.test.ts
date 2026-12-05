/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { createMayListByReview } from "./namespace-list-access";

import type { NamespaceListAccess } from "../cluster-types";

const pods = { group: "", apiName: "pods" };
const secrets = { group: "", apiName: "secrets" };
const widgets = { group: "example.com", apiName: "widgets" };

describe("what the rules review allows listing in a namespace", () => {
  const access: NamespaceListAccess = { sets: [["pods"], ["pods", "secrets"]], byNamespace: { a: 0, b: 1 } };
  const mayList = createMayListByReview(
    () => access,
    () => ["pods", "secrets"],
  );

  it("refuses a known resource the namespace does not allow", () => {
    expect(mayList(secrets, "a")).toBe(false);
    expect(mayList(secrets, "b")).toBe(true);
    expect(mayList(pods, "a")).toBe(true);
  });

  it("allows a namespace it did not review, and a resource it did not know", () => {
    expect(mayList(secrets, "unreviewed")).toBe(true);
    expect(mayList(widgets, "a")).toBe(true);
  });

  it("allows everything without a review", () => {
    expect(
      createMayListByReview(
        () => undefined,
        () => [],
      )(secrets, "a"),
    ).toBe(true);
    expect(
      createMayListByReview(
        () => ({ sets: [], byNamespace: {} }),
        () => [],
      )(secrets, "a"),
    ).toBe(true);
  });

  it("follows a newer review", () => {
    let current: NamespaceListAccess | undefined = access;
    const following = createMayListByReview(
      () => current,
      () => ["pods", "secrets"],
    );

    expect(following(secrets, "a")).toBe(false);

    current = { sets: [["pods", "secrets"]], byNamespace: { a: 0 } };

    expect(following(secrets, "a")).toBe(true);
  });
});
