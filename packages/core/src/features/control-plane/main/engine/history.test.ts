/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { eksProvider } from "../../providers/eks/common/eks-provider";
import { buildView, historyOnly, liveOnly } from "./build-view";
import { ControlPlaneMonitor } from "./monitor";
import { reduceStreamInProcess } from "./reduce-stream";

import type { CatalogId } from "../../common/catalog";
import type { HistoryRange, HistoryResult, SourceRunnerFactory } from "../sources/source-runner";

const start = 1_800_000_000_000;

/** A CloudWatch stand-in that answers every range with one value, and counts its reads. */
const fakeHistory = (reads: HistoryRange[]): SourceRunnerFactory => ({
  kind: "cloudwatch",
  create: () => ({
    run: async () => {
      throw new Error("a history source is never sampled live");
    },
    history: async (context, range): Promise<HistoryResult> => {
      reads.push(range);

      return {
        time: context.now(),
        durationMs: 5,
        range,
        metrics: new Map<CatalogId, never>([
          [
            "storage.dbInUseBytes",
            {
              times: [range.startMs, range.endMs],
              series: new Map([["", { dimensions: {}, values: [1, 2] }]]),
            } as never,
          ],
        ]),
        missing: new Map([["apiserver.requestRate", { reason: "not-exposed", message: "none" }]]),
      };
    },
  }),
});

const monitorOf = (reads: HistoryRange[], clock: { now: number }) =>
  new ControlPlaneMonitor({
    clusterId: "c1",
    selection: { provider: eksProvider, detection: { confidence: 90, signals: [] } },
    fetch: async () => new Response("forbidden", { status: 403 }) as never,
    reduce: reduceStreamInProcess,
    runnerFactories: [fakeHistory(reads)],
    now: () => clock.now,
  });

describe("the history of the Control plane page", () => {
  it("is read when a range is chosen, reused until the source's refresh is due, and read again for another range", async () => {
    const reads: HistoryRange[] = [];
    const clock = { now: start };
    const monitor = monitorOf(reads, clock);

    await monitor.history("1h");
    clock.now += 60_000;
    await monitor.history("1h");
    expect(reads).toHaveLength(1);

    // CloudWatch refreshes every five minutes while the page stays open.
    clock.now += 4 * 60_000;
    await monitor.history("1h");
    expect(reads).toHaveLength(2);

    await monitor.history("24h");
    expect(reads.map(({ range }) => range)).toEqual(["1h", "1h", "24h"]);
    expect(reads[2]).toMatchObject({ stepSeconds: 600, endMs: reads[2].startMs + 24 * 3_600_000 });
    monitor.dispose();
  });

  it("asks a source that gave nothing again after a minute, not at its refresh", async () => {
    const reads: HistoryRange[] = [];
    const clock = { now: start };
    const monitor = new ControlPlaneMonitor({
      clusterId: "c1",
      selection: { provider: eksProvider, detection: { confidence: 90, signals: [] } },
      fetch: async () => new Response("forbidden", { status: 403 }) as never,
      reduce: reduceStreamInProcess,
      runnerFactories: [
        {
          kind: "cloudwatch",
          create: () => ({
            run: async () => {
              throw new Error("never live");
            },
            history: async (context, range) => {
              reads.push(range);

              return {
                time: context.now(),
                durationMs: 1,
                range,
                metrics: new Map(),
                missing: new Map(),
                unavailable: { reason: "no-credentials", message: "none tied" },
              };
            },
          }),
        },
      ],
      now: () => clock.now,
    });

    const failed = await monitor.history("1h");

    // Nothing to show is no data, whatever Live says.
    expect(buildView(monitor, "c1", "1h", failed).status).toBe("unknown");

    clock.now += 30_000;
    await monitor.history("1h");
    expect(reads).toHaveLength(1);

    clock.now += 30_000;
    await monitor.history("1h");
    expect(reads).toHaveLength(2);
    monitor.dispose();
  });

  it("shows a range from the history sources, and says which metrics only Live has", async () => {
    const reads: HistoryRange[] = [];
    const monitor = monitorOf(reads, { now: start });
    const histories = await monitor.history("6h");
    const view = buildView(monitor, "c1", "6h", histories);
    const metric = (id: string) => view.metrics.find((each) => each.id === id);

    expect(view.history.available).toBe(true);
    expect(view.status).toBe("healthy");
    expect(metric("storage.dbInUseBytes")).toMatchObject({ source: "cloudwatch", latest: 2 });
    expect(metric("apiserver.requestRate")?.unavailable).toEqual({ reason: "not-exposed", message: "none" });
    expect(metric("apiserver.longRunning")?.unavailable).toEqual(liveOnly);
    expect(view.sources.find(({ id }) => id === "cloudwatch")).toMatchObject({
      state: "available",
      lastSampleAt: start,
    });
    monitor.dispose();
  });

  it("does not wait on a history source in Live, and says the metric is in the history", () => {
    const monitor = monitorOf([], { now: start });
    const view = buildView(monitor, "c1", "live");

    expect(view.metrics.find(({ id }) => id === "storage.dbInUseBytes")?.unavailable).toEqual(historyOnly);
    expect(view.sources.find(({ id }) => id === "cloudwatch")?.state).toBe("idle");
    monitor.dispose();
  });
});
