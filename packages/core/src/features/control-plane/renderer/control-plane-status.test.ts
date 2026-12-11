/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { requestFromChannelInjectionToken } from "@freelensapp/messaging";
import { reaction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import controlPlaneStatusInjectable, { statusPollMs } from "./control-plane-status.injectable";

import type { ControlPlaneStatus } from "../common/summary";

const healthy = (checkedAt: number): ControlPlaneStatus => ({
  provider: { id: "kubeadm", name: "kubeadm" } as ControlPlaneStatus["provider"],
  status: "healthy",
  readyz: { ok: true, statusCode: 200, checkedAt },
});

describe("control-plane status in the cluster frame", () => {
  let answer: ControlPlaneStatus;
  let changes: ControlPlaneStatus[];
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();

    const di = getDiForUnitTesting();

    answer = healthy(1);
    di.override(hostedClusterIdInjectable, () => "some-cluster-id");
    di.override(requestFromChannelInjectionToken, () => (async () => answer) as never);

    const status = di.inject(controlPlaneStatusInjectable);

    changes = [];
    stop = reaction(
      () => status.get(),
      (value) => value && changes.push(value),
    );
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("tells its observers nothing when main answers what it answered before", async () => {
    await vi.advanceTimersByTimeAsync(0);
    answer = healthy(1);
    await vi.advanceTimersByTimeAsync(statusPollMs * 3);

    expect(changes).toHaveLength(1);
  });

  it("tells them when the status changes", async () => {
    await vi.advanceTimersByTimeAsync(0);
    answer = { ...healthy(2), status: "warning" };
    await vi.advanceTimersByTimeAsync(statusPollMs);

    expect(changes.map((change) => change.status)).toEqual(["healthy", "warning"]);
  });
});
