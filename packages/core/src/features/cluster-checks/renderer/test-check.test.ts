/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { noop } from "@freelensapp/utilities";
import { observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import clusterCheckFindingsInjectable from "./findings.injectable";
import testCheckInjectable from "./test-check.injectable";

import type { ClusterCheckFindings } from "./findings.injectable";

const check = `
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: some-check
spec:
  title: ReplicaSets
  severity: warning
  remedy: None
  resources: [ReplicaSet]
  problem: "true"
`;

describe("testing a check", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("waits for every namespace when only the one of an object with open details is loaded", async () => {
    const di = getDiForUnitTesting();
    const store = observable(
      {
        isLoaded: true,
        failedLoading: false,
        loadedPart: new Set(["alpha"]) as ReadonlySet<string> | undefined,
        items: ["in-alpha"],
      },
      {},
      { deep: false },
    );

    di.override(
      clusterCheckFindingsInjectable,
      () =>
        ({
          storeOf: () => store,
          run: () => noop,
          watchReads: () => noop,
          tryChecks: () => ({ findings: [], stats: new Map() }),
        }) as unknown as ClusterCheckFindings,
    );

    const answered = vi.fn();
    const report = di.inject(testCheckInjectable)(check);

    void report.then(answered);
    await vi.advanceTimersByTimeAsync(1000);
    expect(answered).not.toHaveBeenCalled();

    runInAction(() => {
      store.items = ["in-alpha", "in-zeta"];
      store.loadedPart = undefined;
    });

    expect([...(await report).objectCounts.values()]).toEqual([2]);
  });
});
