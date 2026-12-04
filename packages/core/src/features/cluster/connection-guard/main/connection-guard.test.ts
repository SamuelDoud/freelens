/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../../../../main/getDiForUnitTesting";
import connectionGuardInjectable from "./connection-guard.injectable";

const fingerprint = { cluster: "uid:1", user: "review:a" };
const a = { clusterId: "a", clusterName: "A" };
const b = { clusterId: "b", clusterName: "B" };
const c = { clusterId: "c", clusterName: "C" };
const noop = () => {};

describe("connection guard", () => {
  const guard = () => getDiForUnitTesting().inject(connectionGuardInjectable);

  it("names the connected entry that has the same fingerprint", () => {
    const g = guard();

    expect(g.claim(a, fingerprint, noop)).toBeUndefined();
    expect(g.claim(b, fingerprint, noop)).toEqual(a);
  });

  it("lets an entry claim again, as a reconnect does", () => {
    const g = guard();

    g.claim(a, fingerprint, noop);

    expect(g.claim(a, fingerprint, noop)).toBeUndefined();
  });

  it("allows another user of the same cluster and the same user of another cluster", () => {
    const g = guard();

    g.claim(a, fingerprint, noop);

    expect(g.claim(b, { ...fingerprint, user: "review:b" }, noop)).toBeUndefined();
    expect(g.claim(c, { ...fingerprint, cluster: "uid:2" }, noop)).toBeUndefined();
  });

  it("forgets a released entry", () => {
    const g = guard();

    g.claim(a, fingerprint, noop);
    g.release("a");

    expect(g.claim(b, fingerprint, noop)).toBeUndefined();
  });

  it("does not record a refused entry", () => {
    const g = guard();

    g.claim(a, fingerprint, noop);
    g.claim(b, fingerprint, noop);
    g.release("a");

    expect(g.claim(c, fingerprint, noop)).toBeUndefined();
  });

  it("disconnects the other entry when one replaces it, and records the new one in its place", () => {
    const g = guard();
    const disconnectA = vi.fn();

    g.claim(a, fingerprint, disconnectA);

    expect(g.replace(b, fingerprint, noop)).toEqual(a);
    expect(disconnectA).toHaveBeenCalledOnce();
    expect(g.claim(c, fingerprint, noop)).toEqual(b);
  });

  it("replaces nothing when no other entry has the fingerprint", () => {
    const g = guard();
    const disconnectA = vi.fn();

    g.claim(a, { ...fingerprint, user: "review:b" }, disconnectA);

    expect(g.replace(b, fingerprint, noop)).toBeUndefined();
    expect(disconnectA).not.toHaveBeenCalled();
  });
});
