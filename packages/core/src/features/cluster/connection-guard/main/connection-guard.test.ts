/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { getDiForUnitTesting } from "../../../../main/getDiForUnitTesting";
import connectionGuardInjectable from "./connection-guard.injectable";

const fingerprint = { cluster: "uid:1", user: "review:a" };

describe("connection guard", () => {
  const guard = () => getDiForUnitTesting().inject(connectionGuardInjectable);

  it("names the connected entry that has the same fingerprint", () => {
    const g = guard();

    expect(g.claim({ clusterId: "a", clusterName: "A" }, fingerprint)).toBeUndefined();
    expect(g.claim({ clusterId: "b", clusterName: "B" }, fingerprint)).toEqual({ clusterId: "a", clusterName: "A" });
  });

  it("lets an entry claim again, as a reconnect does", () => {
    const g = guard();

    g.claim({ clusterId: "a", clusterName: "A" }, fingerprint);

    expect(g.claim({ clusterId: "a", clusterName: "A" }, fingerprint)).toBeUndefined();
  });

  it("allows another user of the same cluster and the same user of another cluster", () => {
    const g = guard();

    g.claim({ clusterId: "a", clusterName: "A" }, fingerprint);

    expect(g.claim({ clusterId: "b", clusterName: "B" }, { ...fingerprint, user: "review:b" })).toBeUndefined();
    expect(g.claim({ clusterId: "c", clusterName: "C" }, { ...fingerprint, cluster: "uid:2" })).toBeUndefined();
  });

  it("forgets a released entry", () => {
    const g = guard();

    g.claim({ clusterId: "a", clusterName: "A" }, fingerprint);
    g.release("a");

    expect(g.claim({ clusterId: "b", clusterName: "B" }, fingerprint)).toBeUndefined();
  });

  it("does not record a refused entry", () => {
    const g = guard();

    g.claim({ clusterId: "a", clusterName: "A" }, fingerprint);
    g.claim({ clusterId: "b", clusterName: "B" }, fingerprint);
    g.release("a");

    expect(g.claim({ clusterId: "c", clusterName: "C" }, fingerprint)).toBeUndefined();
  });

  it("records an entry connected anyway, so that it counts for the next one", () => {
    const g = guard();

    g.claim({ clusterId: "a", clusterName: "A" }, fingerprint);
    g.claimAnyway({ clusterId: "b", clusterName: "B" }, fingerprint);
    g.release("a");

    expect(g.claim({ clusterId: "c", clusterName: "C" }, fingerprint)).toEqual({ clusterId: "b", clusterName: "B" });
  });
});
