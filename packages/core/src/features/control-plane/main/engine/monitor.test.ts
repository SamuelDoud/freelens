/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatHealthReport } from "../../common/health-text";
import { genericProvider } from "../../providers/generic/common/generic-provider";
import { ApfDumpSourceRunner } from "../sources/apf-dump";
import { HealthSourceRunner } from "../sources/k8s-health";
import { ObjectsSourceRunner } from "../sources/k8s-objects";
import { PrometheusSourceRunner } from "../sources/k8s-prometheus";
import { buildView } from "./build-view";
import { buildHealthReport } from "./health-report";
import { ControlPlaneMonitor } from "./monitor";
import { reduceStreamInProcess } from "./reduce-stream";

import type { SourceRunnerFactory } from "../sources/source-runner";

const factories: SourceRunnerFactory[] = [
  {
    kind: "k8s-prometheus",
    create: (source) =>
      source.format === "apf-csv" ? new ApfDumpSourceRunner(source) : new PrometheusSourceRunner(source),
  },
  { kind: "k8s-health", create: (source) => new HealthSourceRunner(source) },
  { kind: "k8s-objects", create: (source) => new ObjectsSourceRunner(source) },
];

const metrics = (startTime: number, requests: number) =>
  [
    `process_start_time_seconds ${startTime}`,
    `apiserver_request_total{code="200",verb="GET"} ${requests}`,
    `apiserver_request_total{code="500",verb="GET"} ${requests / 100}`,
    'apiserver_storage_size_bytes{storage_cluster_id="etcd-0"} 2.0e+08',
  ].join("\n");

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

interface FakeCluster {
  metrics: () => string;
  forbidden: Set<string>;
  requests: string[];
}

const fakeFetch = (cluster: FakeCluster) => async (path: string) => {
  cluster.requests.push(path);

  const bare = path.split("?")[0];

  if (cluster.forbidden.has(bare)) {
    return new Response("forbidden", { status: 403, statusText: "Forbidden" }) as never;
  }

  if (bare === "/metrics") return new Response(cluster.metrics()) as never;
  if (bare === "/readyz")
    return new Response("[+]ping ok\n[-]etcd failed: reason withheld\nreadyz check failed", { status: 500 }) as never;
  if (bare === "/livez") return new Response("[+]ping ok\nlivez check passed") as never;
  if (bare === "/debug/api_priority_and_fairness/dump_priority_levels") {
    return new Response("PriorityLevelName, WaitingRequests, RejectedRequests\nglobal-default, 2, 5\n") as never;
  }
  if (bare === "/api/v1/pods") return json({ items: [{}, {}, {}] }) as never;
  if (bare.startsWith("/apis/coordination.k8s.io/v1/namespaces/kube-system/leases/")) {
    return json({ spec: { renewTime: new Date(Date.now() - 5_000).toISOString(), leaseDurationSeconds: 15 } }) as never;
  }

  return new Response("not found", { status: 404 }) as never;
};

describe("ControlPlaneMonitor", () => {
  let cluster: FakeCluster;
  let requests = 0;

  const monitorOf = () =>
    new ControlPlaneMonitor({
      selection: { provider: genericProvider, detection: { confidence: 0, signals: [] } },
      fetch: fakeFetch(cluster),
      reduce: reduceStreamInProcess,
      runnerFactories: factories,
      now: () => Date.now(),
      wait: (ms) => vi.advanceTimersByTimeAsync(ms).then(() => {}),
    });

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    requests = 1000;
    cluster = {
      metrics: () => metrics(1.7e9, (requests += 1000)),
      forbidden: new Set(),
      requests: [],
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("samples while the page asks, with rates from the second sample on", async () => {
    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(0);

    expect(
      buildView(monitor, "c", "live").metrics.find(({ id }) => id === "apiserver.requestRate")?.unavailable?.reason,
    ).toBe("sampling");

    await vi.advanceTimersByTimeAsync(15_000);

    const view = buildView(monitor, "c", "live");
    const requestRate = view.metrics.find(({ id }) => id === "apiserver.requestRate")!;
    const errorRatio = view.metrics.find(({ id }) => id === "apiserver.errorRatio")!;

    expect(requestRate.source).toBe("apiserver");
    expect(requestRate.latest).toBeCloseTo(1010 / 15);
    expect(errorRatio.latest).toBeCloseTo(10 / 1010);
    expect(errorRatio.severity).toBeUndefined();
    expect(view.metrics.find(({ id }) => id === "storage.dbSizeBytes")?.latest).toBe(2e8);
    expect(view.metrics.find(({ id }) => id === "scheduler.unscheduledPods")?.latest).toBe(3);
    monitor.dispose();
  });

  it("reports a failing readiness check as critical, with the check that failed", async () => {
    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(0);

    const view = buildView(monitor, "c", "live");
    const readyz = view.metrics.find(({ id }) => id === "health.readyz")!;

    expect(readyz.severity).toBe("critical");
    expect(readyz.checks).toContainEqual({ name: "etcd", ok: false, message: "reason withheld" });
    expect(view.status).toBe("critical");
    monitor.dispose();
  });

  it("reads the flow-control dump only because the metrics lack flow control", async () => {
    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(15_000);

    const apfDumps = cluster.requests.filter((path) => path.startsWith("/debug/api_priority_and_fairness"));
    const inQueue = buildView(monitor, "c", "live").metrics.find(({ id }) => id === "apf.inQueue")!;

    expect(apfDumps.length).toBeGreaterThan(0);
    expect(inQueue.source).toBe("apf-dump");
    expect(inQueue.latest).toBe(2);
    monitor.dispose();
  });

  it("gives the RBAC rule to copy when the API server refuses /metrics", async () => {
    cluster.forbidden.add("/metrics");

    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(0);

    const view = buildView(monitor, "c", "live");
    const requestRate = view.metrics.find(({ id }) => id === "apiserver.requestRate")!;

    expect(requestRate.unavailable?.reason).toBe("forbidden");
    expect(requestRate.unavailable?.fix?.text).toContain('nonResourceURLs: ["/metrics"]');
    expect(view.sources.find(({ id }) => id === "apiserver")?.state).toBe("unavailable");
    monitor.dispose();
  });

  it("computes rates only between samples of the same API server", async () => {
    let replica = 0;

    cluster.metrics = () => {
      replica += 1;

      // Two API servers answer in turn, each with its own counter.
      return metrics(replica % 2 === 0 ? 1.7e9 : 1.6e9, replica % 2 === 0 ? 100_000 + replica * 150 : replica * 15);
    };

    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(45_000);

    const view = buildView(monitor, "c", "live");
    const requestRate = view.metrics.find(({ id }) => id === "apiserver.requestRate")!;

    expect(view.replicas.seen).toBe(2);
    expect(requestRate.replicaNote).toBe("one API server of 2");
    // Between samples 2 and 4 of one server, 30 s apart: (100600 - 100300) × 1.01 / 30.
    expect(requestRate.latest).toBeCloseTo((300 * 1.01) / 30);
    monitor.dispose();
  });

  it("stops at once when paused, and a minute after the page stops asking", async () => {
    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(0);
    monitor.pause();

    const afterPause = cluster.requests.length;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(cluster.requests.length).toBe(afterPause);

    monitor.touch();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    const afterGrace = cluster.requests.length;

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cluster.requests.length).toBe(afterGrace);
    expect(monitor.isSampling()).toBe(false);
    monitor.dispose();
  });

  it("leaves out of the view what the provider does not publish, and names it once", async () => {
    const monitor = monitorOf();

    monitor.touch();
    await vi.advanceTimersByTimeAsync(0);

    const view = buildView(monitor, "c", "live");
    const ids = view.metrics.map(({ id }) => id);

    expect(view.provider.notPublished).toEqual(expect.arrayContaining(["etcd.hasLeader", "kcm.workqueueDepth"]));
    expect(ids).not.toContain("etcd.hasLeader");
    expect(ids).not.toContain("storage.dbUsagePercent");
    expect(ids).toContain("storage.dbSizeBytes");
    expect(ids).toContain("scheduler.unscheduledPods");
    monitor.dispose();
  });

  it("takes two samples ten seconds apart for the AI tool when the page is closed, and keeps names out of its text", async () => {
    const monitor = monitorOf();

    await monitor.sampleForReport();

    const report = buildHealthReport(monitor, "1h", undefined, Date.now());
    const text = formatHealthReport(report);
    const requestRate = report.metrics.find(({ id }) => id === "apiserver.requestRate")!;

    expect(requestRate.stats?.current).toBeCloseTo(1010 / 10);
    expect(report.historyNote).toContain("Only live samples");
    expect(text).toContain("Readiness checks [CRITICAL]: 1 of 2 failing: etcd (reason withheld)");
    expect(text).toContain(
      "Kubernetes does not publish: Database in use, Database usage, etcd has a leader, etcd leader changes, Pending pods,",
    );
    expect(text.match(/Pending pods/g)).toHaveLength(1);
    expect(report.metrics.map(({ id }) => id)).not.toContain("scheduler.pendingPods");
    expect(text.length).toBeLessThan(8 * 1024);
    expect(monitor.isSampling()).toBe(false);
    monitor.dispose();
  });
});
