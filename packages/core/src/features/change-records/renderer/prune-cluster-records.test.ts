/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import hostedClusterIdInjectable from "../../../renderer/cluster-frame-context/hosted-cluster-id.injectable";
import { getDiForUnitTesting } from "../../../renderer/getDiForUnitTesting";
import changeSettingsInjectable from "./change-settings.injectable";
import pruneClusterRecordsInjectable from "./prune-cluster-records.injectable";

describe("pruning the change records of a cluster", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (prune: () => Promise<unknown>) => {
    const di = getDiForUnitTesting();
    const update = vi.fn();

    di.override(hostedClusterIdInjectable, () => "some-cluster");
    di.override(
      changeSettingsInjectable,
      () =>
        ({
          refresh: async () => {},
          recordsInCluster: () => true,
          local: () => ({ lastPrunedAt: undefined }),
          shared: () => ({ retentionDays: 30 }),
          update,
          records: { prune },
        }) as never,
    );
    di.override(
      loggerInjectionToken,
      () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, silly: () => {} }) as never,
    );
    di.inject(pruneClusterRecordsInjectable).run();

    return { update };
  };

  it("a failed prune leaves lastPrunedAt unset", async () => {
    const { update } = setup(async () => {
      throw new Error("unavailable");
    });

    await vi.advanceTimersByTimeAsync(61_000);

    expect(update).not.toHaveBeenCalled();
  });

  it("sets lastPrunedAt after a run that read the records, and sooner when records are left", async () => {
    const finished = setup(async () => ({ deleted: 3, more: false, forbidden: false }));

    await vi.advanceTimersByTimeAsync(61_000);
    expect(finished.update).toHaveBeenCalledWith({ lastPrunedAt: expect.any(Number) });
    expect(finished.update.mock.calls[0][0].lastPrunedAt).toBeGreaterThanOrEqual(Date.now() - 1000);

    const unfinished = setup(async () => ({ deleted: 2000, more: true, forbidden: false }));

    await vi.advanceTimersByTimeAsync(61_000);
    expect(unfinished.update.mock.calls[0][0].lastPrunedAt).toBeLessThan(Date.now() - 22 * 60 * 60 * 1000);
  });
});
