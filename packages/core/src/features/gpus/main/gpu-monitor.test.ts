/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { dcgmExporter } from "../common/exporters";
import { fleetOfReadings, GpuMonitor, maxTrackedGpus, signalsTtlMs } from "./gpu-monitor";

import type { PrometheusGpuSchema } from "../common/promql";
import type { GpuReading } from "../common/readings";
import type { GpuViewRequest } from "../common/view";
import type { ExporterGpuSource } from "./exporter-source";
import type { PrometheusGpuSource } from "./prometheus-source";

const schema: PrometheusGpuSchema = {
  exporter: dcgmExporter,
  present: new Set(["DCGM_FI_DEV_GPU_UTIL"]),
  nodeLabel: "Hostname",
  matchers: [],
};

const reading = (node: string, index: number, util: number): GpuReading => ({
  key: `${node}/${index}`,
  node,
  index: String(index),
  pods: [],
  values: { util, fbUsed: 100 },
  at: 0,
});

const request = (nodes: string[], extra: Partial<GpuViewRequest> = {}): GpuViewRequest => ({
  clusterId: "c",
  range: "live",
  nodes,
  exporters: [],
  gpuNodes: nodes.length,
  ...extra,
});

const setup = (withPrometheus: boolean) => {
  let time = 0;
  const calls = { live: 0, fleet: 0, signals: 0, rounds: 0 };
  const prometheus = {
    schema: async () => (withPrometheus ? schema : { reason: "not-found", message: "none" }),
    live: async (_: unknown, nodes: readonly string[]) => {
      calls.live += 1;

      return nodes.flatMap((node) => [reading(node, 0, 10), reading(node, 1, 30)]);
    },
    fleet: async () => {
      calls.fleet += 1;

      return { source: "prometheus" as const, gpus: 2, busyAvg: 20, at: time };
    },
    history: async () => [],
    signals: async () => {
      calls.signals += 1;

      return {
        at: time,
        source: "prometheus" as const,
        notCollected: [],
        idleSettings: { thresholdPercent: 5, windowMinutes: 60 },
      };
    },
  } as unknown as PrometheusGpuSource;
  const exporters = {
    round: async (targets: readonly { node: string; namespace: string; pod: string }[]) => {
      calls.rounds += 1;

      return {
        at: time,
        durationMs: 10,
        reads: targets.map((target) => ({
          target,
          at: time,
          durationMs: 10,
          readings: [reading(target.node, 0, 50)],
        })),
      };
    },
  } as unknown as ExporterGpuSource;
  const monitor = new GpuMonitor({ prometheus, exporters, now: () => time });

  return { monitor, calls, advance: (ms: number) => (time += ms) };
};

describe("the GPU monitor", () => {
  it("reads Prometheus at most once an interval, however often the view asks", async () => {
    const { monitor, calls, advance } = setup(true);

    const first = await monitor.view(request(["a"]));

    expect(first.liveSource).toBe("prometheus");
    expect(first.readings).toHaveLength(2);
    expect(first.fleet?.busyAvg).toBe(20);

    await monitor.view(request(["a"]));
    advance(10_000);
    await monitor.view(request(["a"]));

    expect(calls.live).toBe(1);

    advance(30_000);
    await monitor.view(request(["a"]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls.live).toBe(2);
    expect(calls.fleet).toBe(2);
  });

  it("reads exporters when Prometheus has no GPU metrics, and fills the fleet from them", async () => {
    const { monitor, calls } = setup(false);
    const target = (node: string) => ({
      exporter: "dcgm",
      node,
      namespace: "gpu-operator",
      pod: `exporter-${node}`,
      port: 9400,
    });

    const view = await monitor.view(
      request(["a"], { exporters: [target("a")], sweep: [target("b"), target("c")], gpuNodes: 3 }),
    );

    expect(view.liveSource).toBe("exporters");
    expect(calls.rounds).toBe(1);
    expect(view.readings.map(({ node }) => node)).toEqual(["a"]);
    expect(view.fleet).toMatchObject({ source: "exporters", gpus: 3, nodesSampled: 3, busyAvg: 50 });
    expect(view.sources.find(({ id }) => id === "prometheus")?.state).toBe("unavailable");
  });

  it("answers the checks from one read in five minutes", async () => {
    const { monitor, calls, advance } = setup(true);
    const settings = { thresholdPercent: 5, windowMinutes: 60 };

    await monitor.signals(settings);
    await monitor.signals(settings);
    advance(signalsTtlMs - 1);
    await monitor.signals(settings);

    expect(calls.signals).toBe(1);

    await monitor.signals({ thresholdPercent: 10, windowMinutes: 60 });

    expect(calls.signals).toBe(2);
  });

  it("without Prometheus, never says GPUs are idle or not throttled", async () => {
    const { monitor } = setup(false);
    const signals = await monitor.signals({ thresholdPercent: 5, windowMinutes: 60 });

    expect(signals.idle).toBeUndefined();
    expect(signals.throttle).toBeUndefined();
    expect(signals.notCollected).toEqual(expect.arrayContaining(["idle", "throttle", "xid", "memory"]));
  });

  it("keeps live series for a bounded number of GPUs", async () => {
    const { monitor, advance } = setup(true);
    const nodes = Array.from({ length: maxTrackedGpus }, (_, index) => `n${index}`);

    for (let page = 0; page < nodes.length; page += 10) {
      await monitor.view(request(nodes.slice(page, page + 10)));
      advance(60_000);
    }

    const view = await monitor.view(request(nodes.slice(0, 10)));

    expect(Object.keys(view.live).length).toBeLessThanOrEqual(maxTrackedGpus);
  });

  it("computes the fleet's percentiles from what the exporters gave", () => {
    const fleet = fleetOfReadings(
      [{ at: 0, source: "exporters", readings: [reading("a", 0, 10), reading("a", 1, 90)] }],
      0,
    );

    expect(fleet).toMatchObject({ gpus: 2, busyAvg: 50, busyP95: 90, fbUsed: 200, nodesSampled: 1 });
  });
});
