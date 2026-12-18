/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { noop } from "es-toolkit";
import { action, autorun, computed, observable, reaction, runInAction } from "mobx";
import { resetNowInternalState } from "mobx-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import requestClusterMetricsByNodeNamesInjectable from "../../../common/k8s-api/endpoints/metrics.api/request-cluster-metrics-by-node-names.injectable";
import frameActivityInjectable from "../../../features/frame-activity/renderer/frame-activity.injectable";
import { getDiForUnitTesting } from "../../getDiForUnitTesting";
import clusterOverviewMetricsInjectable, { clusterOverviewResourceMetrics } from "./cluster-metrics.injectable";
import metricsTimeRangeStorageInjectable from "./overview/metrics-time-range-storage.injectable";
import selectedMetricsTimeRangeInjectable from "./overview/selected-metrics-time-range.injectable";
import selectedNodeRoleForMetricsInjectable from "./overview/selected-node-role-for-metrics.injectable";

import type { IObservableValue } from "mobx";

import type { MetricData } from "../../../common/k8s-api/endpoints/metrics.api";
import type { ClusterMetricKey } from "../../../common/k8s-api/endpoints/metrics.api/request-cluster-metrics-by-node-names.injectable";
import type { ClusterOverviewMetrics } from "./cluster-metrics.injectable";
import type { MetricNodeRole } from "./overview/storage.injectable";

describe("cluster-overview-metrics injectable", () => {
  const timestamps = { start: 100, end: 200, range: 100 };
  const sentTimestamps = { ...timestamps, signal: expect.any(AbortSignal), metrics: expect.any(Array) };

  const setup = ({
    role,
    masterNodes,
    workerNodes,
  }: {
    role: MetricNodeRole;
    masterNodes: string[];
    workerNodes: string[];
  }) => {
    const di = getDiForUnitTesting();
    const requestClusterMetricsByNodeNames = vi.fn().mockResolvedValue({});
    const nodes = (role === "master" ? masterNodes : workerNodes).map((name) => ({ getName: () => name }));

    di.override(requestClusterMetricsByNodeNamesInjectable, () => requestClusterMetricsByNodeNames);
    di.override(
      selectedMetricsTimeRangeInjectable,
      () => ({ timestamps: computed(() => timestamps), value: computed(() => ({ duration: 100 })) }) as never,
    );
    di.override(
      selectedNodeRoleForMetricsInjectable,
      () =>
        ({
          value: computed(() => role),
          nodes: computed(() => nodes),
          hasMasterNodes: computed(() => masterNodes.length > 0),
          hasWorkerNodes: computed(() => workerNodes.length > 0),
          set: vi.fn(),
        }) as never,
    );

    di.inject(clusterOverviewMetricsInjectable).value.get();

    return { requestClusterMetricsByNodeNames };
  };

  it("does not filter by node names when the cluster only has worker nodes", () => {
    const { requestClusterMetricsByNodeNames } = setup({
      role: "worker",
      masterNodes: [],
      workerNodes: ["worker-1", "worker-2"],
    });

    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith([], sentTimestamps);
  });

  it("does not filter by node names when the cluster only has master nodes", () => {
    const { requestClusterMetricsByNodeNames } = setup({
      role: "master",
      masterNodes: ["master-1"],
      workerNodes: [],
    });

    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith([], sentTimestamps);
  });

  it("does not filter by node names before the nodes are loaded", () => {
    const { requestClusterMetricsByNodeNames } = setup({
      role: "worker",
      masterNodes: [],
      workerNodes: [],
    });

    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith([], sentTimestamps);
  });

  it("filters by the worker node names when the cluster has both roles and worker is selected", () => {
    const { requestClusterMetricsByNodeNames } = setup({
      role: "worker",
      masterNodes: ["master-1"],
      workerNodes: ["worker-1", "worker-2"],
    });

    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith(["worker-1", "worker-2"], sentTimestamps);
  });

  it("filters by the master node names when the cluster has both roles and master is selected", () => {
    const { requestClusterMetricsByNodeNames } = setup({
      role: "master",
      masterNodes: ["master-1"],
      workerNodes: ["worker-1", "worker-2"],
    });

    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith(["master-1"], sentTimestamps);
  });

  describe("given a cluster with both roles, while the overview is shown", () => {
    const node = (name: string) => ({ getName: () => name });
    const metric = (value: string): MetricData => ({
      status: "success",
      data: { resultType: "matrix", result: [{ metric: {}, values: [[1, value]] }] },
    });
    const answerOf = (keys: ClusterMetricKey[]) => Object.fromEntries(keys.map((key) => [key, metric(key)]));

    let role: IObservableValue<MetricNodeRole>;
    let workerNodes: IObservableValue<{ getName: () => string }[]>;
    let selectedTimestamps: IObservableValue<typeof timestamps>;
    let timeRange: IObservableValue<{ duration: number }>;
    let sent: {
      nodeNames: string[];
      keys: ClusterMetricKey[];
      signal: AbortSignal;
      resolve: (value: object) => void;
    }[];
    let metrics: ClusterOverviewMetrics;
    let dispose: () => void;

    const flush = () => new Promise((resolve) => setTimeout(resolve));
    const partOf = (key: ClusterMetricKey, from = 0) => {
      const part = sent.slice(from).find(({ keys }) => keys.includes(key));

      if (!part) {
        throw new Error(`no part of ${key} was sent`);
      }

      return part;
    };
    const answer = (from = 0) => {
      for (const part of sent.slice(from)) {
        part.resolve(answerOf(part.keys));
      }

      return flush();
    };

    beforeEach(() => {
      const di = getDiForUnitTesting();

      role = observable.box<MetricNodeRole>("worker");
      workerNodes = observable.box([node("worker-1"), node("worker-2")], { deep: false });
      selectedTimestamps = observable.box(timestamps, { deep: false });
      timeRange = observable.box({ duration: 100 });
      sent = [];

      di.override(
        requestClusterMetricsByNodeNamesInjectable,
        () => (nodeNames, params) =>
          new Promise((resolve) => {
            sent.push({
              nodeNames,
              keys: params?.metrics ?? [],
              signal: params?.signal as AbortSignal,
              resolve,
            });
          }),
      );
      di.override(
        selectedMetricsTimeRangeInjectable,
        () =>
          ({
            timestamps: computed(() => selectedTimestamps.get()),
            value: computed(() => timeRange.get()),
          }) as never,
      );
      di.override(
        selectedNodeRoleForMetricsInjectable,
        () =>
          ({
            value: computed(() => role.get()),
            nodes: computed(() => (role.get() === "master" ? [node("master-1")] : workerNodes.get().slice())),
            hasMasterNodes: computed(() => true),
            hasWorkerNodes: computed(() => true),
            set: vi.fn(),
          }) as never,
      );

      metrics = di.inject(clusterOverviewMetricsInjectable);
      dispose = autorun(() => metrics.value.get());
    });

    afterEach(() => {
      dispose();
    });

    it("sends one request per resource, together, with the signal of the refresh", () => {
      expect(sent.map(({ nodeNames }) => nodeNames)).toEqual([
        ["worker-1", "worker-2"],
        ["worker-1", "worker-2"],
        ["worker-1", "worker-2"],
      ]);
      expect(new Set(sent.map(({ signal }) => signal)).size).toBe(1);
    });

    it("asks for each metric of the overview once", () => {
      const asked = sent.flatMap(({ keys }) => keys);

      expect(asked).toHaveLength(13);
      expect(new Set(asked)).toEqual(new Set(Object.values(clusterOverviewResourceMetrics).flat()));
    });

    it("shows the metrics of a resource that answered, while a slow one is still running", async () => {
      partOf("memoryUsage").resolve(answerOf(partOf("memoryUsage").keys));
      partOf("podUsage").resolve(answerOf(partOf("podUsage").keys));
      await flush();

      expect(metrics.visible.get()).toMatchObject({ memoryUsage: metric("memoryUsage"), podUsage: metric("podUsage") });
      expect(metrics.visible.get().cpuUsage).toBeUndefined();
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.memory)).toBe(false);
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.cpu)).toBe(true);
    });

    it("leaves the metrics of a failed part empty, and shows the others", async () => {
      // The route answers a part whose queries all failed with no metrics
      partOf("cpuUsage").resolve({});
      partOf("memoryUsage").resolve(answerOf(partOf("memoryUsage").keys));
      partOf("podUsage").resolve(answerOf(partOf("podUsage").keys));
      await flush();

      expect(metrics.visible.get().cpuUsage).toBeUndefined();
      expect(metrics.visible.get().memoryUsage).toEqual(metric("memoryUsage"));
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.cpu)).toBe(false);
      expect(metrics.pending.get()).toBe(false);
    });

    it("sends nothing when a node changes but keeps its name and role", async () => {
      await answer();

      runInAction(() => workerNodes.set([node("worker-2"), node("worker-1")]));
      await flush();

      expect(sent).toHaveLength(3);
    });

    it("sends the queries again when the set of node names changes", async () => {
      await answer();

      runInAction(() => workerNodes.set([node("worker-1"), node("worker-3")]));

      expect(sent.slice(3).map(({ nodeNames }) => nodeNames)).toEqual([
        ["worker-1", "worker-3"],
        ["worker-1", "worker-3"],
        ["worker-1", "worker-3"],
      ]);
    });

    describe("when the minute ticks while the part of a slow resource runs", () => {
      beforeEach(async () => {
        partOf("memoryUsage").resolve(answerOf(partOf("memoryUsage").keys));
        partOf("podUsage").resolve(answerOf(partOf("podUsage").keys));
        await flush();

        runInAction(() => selectedTimestamps.set({ start: 160, end: 260, range: 100 }));
        await flush();
      });

      it("sends nothing, and does not cancel the slow part", () => {
        expect(sent).toHaveLength(3);
        expect(partOf("cpuUsage").signal.aborted).toBe(false);
      });

      it("sends every part of the next refresh once the slow part settles", async () => {
        partOf("cpuUsage").resolve(answerOf(partOf("cpuUsage").keys));
        await flush();

        expect(sent).toHaveLength(6);
      });

      it("keeps showing the metrics of the previous refresh while the next one asks for them again", async () => {
        partOf("cpuUsage").resolve(answerOf(partOf("cpuUsage").keys));
        await flush();

        expect(metrics.visible.get()).toMatchObject({
          cpuUsage: metric("cpuUsage"),
          memoryUsage: metric("memoryUsage"),
        });
        expect(metrics.waitsFor(clusterOverviewResourceMetrics.cpu)).toBe(false);
      });
    });

    it("replaces a running refresh, and cancels every part of it, when the user selects another role", async () => {
      partOf("podUsage").resolve(answerOf(partOf("podUsage").keys));
      await flush();

      runInAction(() => role.set("master"));

      expect(sent.slice(0, 3).every(({ signal }) => signal.aborted)).toBe(true);
      expect(sent.slice(3).map(({ nodeNames }) => nodeNames)).toEqual([["master-1"], ["master-1"], ["master-1"]]);
    });

    it("hides a metric of another time range until the refresh for the selected one answers it", async () => {
      await answer();

      runInAction(() => timeRange.set({ duration: 200 }));

      expect(sent.slice(0, 3).some(({ signal }) => signal.aborted)).toBe(false);
      expect(metrics.visible.get()).toEqual({});
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.pods)).toBe(true);

      partOf("podUsage", 3).resolve(answerOf(partOf("podUsage", 3).keys));
      await flush();

      expect(Object.keys(metrics.visible.get())).toEqual(clusterOverviewResourceMetrics.pods);
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.pods)).toBe(false);
      expect(metrics.waitsFor(clusterOverviewResourceMetrics.cpu)).toBe(true);
    });
  });
});

describe("cluster-overview-metrics injectable and the last-point metrics", () => {
  const defaultKeys = [
    "memoryUsage",
    "memoryRequests",
    "memoryLimits",
    "memoryCapacity",
    "memoryAllocatableCapacity",
    "cpuUsage",
    "cpuRequests",
    "cpuLimits",
    "cpuCapacity",
    "cpuAllocatableCapacity",
    "podUsage",
    "podCapacity",
    "podAllocatableCapacity",
  ];

  const setup = (timestamps: { start: number; end: number; range: number }) => {
    const di = getDiForUnitTesting();
    const requestClusterMetricsByNodeNames = vi.fn(async (_names: string[], params?: { metrics?: string[] }) =>
      Object.fromEntries((params?.metrics ?? defaultKeys).map((key) => [key, { data: { result: [] } }])),
    );

    di.override(requestClusterMetricsByNodeNamesInjectable, () => requestClusterMetricsByNodeNames as never);
    di.override(
      selectedMetricsTimeRangeInjectable,
      () => ({ timestamps: computed(() => timestamps), value: computed(() => ({ duration: null })) }) as never,
    );
    di.override(
      selectedNodeRoleForMetricsInjectable,
      () =>
        ({
          value: computed(() => "worker"),
          nodes: computed(() => []),
          hasMasterNodes: computed(() => false),
          hasWorkerNodes: computed(() => true),
        }) as never,
    );

    return { requestClusterMetricsByNodeNames, metrics: di.inject(clusterOverviewMetricsInjectable) };
  };

  type Params = { start: number; end: number; step?: number; metrics: string[] };

  it("asks for the series, each with a cheap query of its part, over the whole range, and the other metrics over the end of it", async () => {
    const { requestClusterMetricsByNodeNames, metrics } = setup({ start: 10_000, end: 13_600, range: 3600 });

    metrics.value.get();
    await vi.waitFor(() => expect(requestClusterMetricsByNodeNames).toHaveBeenCalledTimes(5));

    const calls = requestClusterMetricsByNodeNames.mock.calls.map(([, params]) => params as unknown as Params);
    const whole = calls.filter((params) => params.start === 10_000);
    const lastPoints = calls.filter((params) => params.start !== 10_000);

    expect(whole.map((params) => params.metrics)).toEqual([
      ["cpuUsage", "cpuCapacity"],
      ["memoryUsage", "memoryCapacity"],
    ]);

    for (const params of lastPoints) {
      expect(params.end).toBe(13_600);
      expect(params.step).toBe(60);
      expect((params.start - 10_000) % 60).toBe(0);
      expect(params.end - params.start).toBeLessThanOrEqual(7 * 60);
    }

    expect(calls.flatMap((params) => params.metrics).sort()).toEqual([...defaultKeys].sort());
  });

  it("gives the same set of metrics as one request for everything", async () => {
    const { metrics } = setup({ start: 10_000, end: 13_600, range: 3600 });

    metrics.value.get();
    await vi.waitFor(() => expect(Object.keys(metrics.value.get() ?? {}).sort()).toEqual([...defaultKeys].sort()));
  });

  it("makes one request per part for a range that is not longer than the end of it", async () => {
    const { requestClusterMetricsByNodeNames, metrics } = setup({ start: 100, end: 400, range: 300 });

    metrics.value.get();
    await vi.waitFor(() => expect(requestClusterMetricsByNodeNames).toHaveBeenCalledTimes(3));
    expect(requestClusterMetricsByNodeNames).toHaveBeenCalledWith(
      [],
      expect.objectContaining({
        start: 100,
        end: 400,
        range: 300,
        metrics: ["cpuUsage", "cpuRequests", "cpuLimits", "cpuCapacity", "cpuAllocatableCapacity"],
      }),
    );
  });
});

describe("cluster-overview-metrics injectable and the clock", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetNowInternalState();
  });

  const setup = (initialRange: { duration: number | null; customStart?: number; customEnd?: number }) => {
    // The clocks are shared by interval: one made under real timers would not tick under fake ones.
    resetNowInternalState();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    const di = getDiForUnitTesting();
    const requestClusterMetricsByNodeNames = vi.fn().mockResolvedValue({});
    const state = observable.box(initialRange, { deep: false });
    const active = observable.box(true);

    di.override(requestClusterMetricsByNodeNamesInjectable, () => requestClusterMetricsByNodeNames);
    di.override(
      metricsTimeRangeStorageInjectable,
      () =>
        ({
          get: () => state.get(),
          set: action((value: never) => state.set(value)),
          merge: action((update: object) => state.set({ ...state.get(), ...update } as never)),
        }) as never,
    );
    di.override(frameActivityInjectable, () => computed(() => active.get()));
    di.override(
      selectedNodeRoleForMetricsInjectable,
      () =>
        ({
          value: computed(() => "worker"),
          nodes: computed(() => []),
          hasMasterNodes: computed(() => false),
          hasWorkerNodes: computed(() => true),
        }) as never,
    );

    // A chart on screen observes the value, as the overview does.
    reaction(() => di.inject(clusterOverviewMetricsInjectable).value.get(), noop);

    // A refresh asks for the series, and for the rest of the metrics besides.
    const refreshes = () =>
      requestClusterMetricsByNodeNames.mock.calls.filter(([, params]) => params?.metrics?.includes("cpuUsage")).length;

    return { requestClusterMetricsByNodeNames, refreshes, active };
  };

  it("asks again every minute for a range that follows the clock while it is shown", async () => {
    const { refreshes } = setup({ duration: 3600 });

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 500);

    expect(refreshes()).toBe(4);
  });

  it("does not ask again while the frame is hidden, and asks once it is shown again", async () => {
    const { requestClusterMetricsByNodeNames, refreshes, active } = setup({ duration: 3600 });

    action(() => active.set(false))();
    await vi.advanceTimersByTimeAsync(0);
    requestClusterMetricsByNodeNames.mockClear();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(refreshes()).toBe(0);

    action(() => active.set(true))();
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshes()).toBe(1);
  });

  it("does not ask again for a custom range, which does not move", async () => {
    const { refreshes } = setup({ duration: null, customStart: 1000, customEnd: 2000 });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(refreshes()).toBe(1);
  });
});
