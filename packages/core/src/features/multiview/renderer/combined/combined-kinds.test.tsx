/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { CronJob, Job } from "@freelensapp/kube-object";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advanceFakeTime, testUsingFakeTime } from "../../../../test-utils/use-fake-time";
import { CombinedItem } from "./combined-item";
import { combinedKinds, kubeRow } from "./combined-kinds";

import type { KubeObject } from "@freelensapp/kube-object";
import type { StrictReactNode } from "@freelensapp/utilities";

import type { CombinedKindId } from "../../common/combined-protocol";
import type { KubeCombinedKind } from "./combined-kinds";

const metadata = { name: "some-name", namespace: "default", uid: "some-uid", resourceVersion: "1", selfLink: "/some" };

// A row is made when its object changes, so a text that depends on the time has to update itself.
describe("the times in the Combined lists", () => {
  beforeEach(() => {
    testUsingFakeTime("2015-10-21T07:28:00Z");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const columnOf = (kindId: CombinedKindId, columnId: string, object: KubeObject) => {
    const kind = combinedKinds.find(({ id }) => id === kindId) as unknown as KubeCombinedKind;
    const column = kind.columns.find(({ id }) => id === columnId)!;
    // As it arrives from the frame of the cluster
    const row = structuredClone(kubeRow(kind, object, { rowNumber: () => 1 }));
    const item = new CombinedItem("some-cluster", "some-cluster", row);

    return {
      container: render(<div>{column.content(item) as StrictReactNode}</div>).container,
      sortValue: () => column.sortValue?.(item),
    };
  };
  const jobWith = (status: object) =>
    new Job({ apiVersion: "batch/v1", kind: "Job", metadata, spec: { template: { spec: {} } }, status } as never);
  const cronJobWith = (status: object) =>
    new CronJob({
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata,
      spec: { schedule: "* * * * *" },
      status,
    } as never);

  it("count the duration of a running job", () => {
    const { container, sortValue } = columnOf("jobs", "duration", jobWith({ startTime: "2015-10-21T07:27:50Z" }));

    expect(container).toHaveTextContent("10s");
    expect(sortValue()).toBe(10_000);
    advanceFakeTime(5000);
    expect(container).toHaveTextContent("15s");
    expect(sortValue()).toBe(15_000);
  });

  it("keep the duration of a finished job, and of one that has not started", () => {
    const status = { startTime: "2015-10-21T07:00:00Z", completionTime: "2015-10-21T07:00:30Z" };
    const finished = columnOf("jobs", "duration", jobWith(status));
    const pending = columnOf("jobs", "duration", jobWith({}));

    advanceFakeTime(5000);
    expect(finished.container).toHaveTextContent("30s");
    expect(pending.container).toHaveTextContent("0s");
  });

  it("count the time since the last schedule of a cron job", () => {
    const scheduled = columnOf("cronjobs", "last-schedule", cronJobWith({ lastScheduleTime: "2015-10-21T07:27:50Z" }));
    const never = columnOf("cronjobs", "last-schedule", cronJobWith({}));

    expect(scheduled.container).toHaveTextContent("10s");
    advanceFakeTime(5000);
    expect(scheduled.container).toHaveTextContent("15s");
    expect(never.container).toHaveTextContent("-");
  });
});
