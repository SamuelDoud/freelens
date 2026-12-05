/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The parts of a control plane, in the order the page shows them. */
export const controlPlaneComponents = [
  "health",
  "apiserver",
  "flowcontrol",
  "storage",
  "scheduler",
  "controller-manager",
  "webhooks",
  "resources",
] as const;

export type ControlPlaneComponent = (typeof controlPlaneComponents)[number];

export const componentTitles: Record<ControlPlaneComponent, string> = {
  health: "Health checks",
  apiserver: "API server",
  flowcontrol: "Flow control",
  storage: "Storage",
  scheduler: "Scheduler",
  "controller-manager": "Controller manager",
  webhooks: "Webhooks",
  resources: "Control-plane resources",
};

/**
 * - `gauge`: a value at a point in time.
 * - `rate`: per second (or per hour, by the unit), computed from a counter.
 * - `ratio`: a fraction between 0 and 1.
 * - `quantile`: a latency percentile, in seconds.
 * - `status`: a set of named checks, each passing or failing.
 */
export type MetricKind = "gauge" | "rate" | "ratio" | "quantile" | "status";

export type MetricUnit =
  | "req/s"
  | "req"
  | "ev/s"
  | "/s"
  | "/h"
  | "s"
  | "seats"
  | "bytes"
  | "percent"
  | "objects"
  | "pods"
  | "items"
  | "";

/**
 * The dimensions a catalog metric may be split by. The values of the first group are normalized by
 * the engine; the others are as the cluster names them, which makes them cluster text.
 */
export type Dimension =
  | "verb"
  | "codeClass"
  | "queue"
  | "result"
  | "requestKind"
  | "webhookType"
  | "rejected"
  | "name"
  | "resource"
  | "priorityLevel"
  | "flowSchema"
  | "reason"
  | "operation"
  | "errorType"
  | "zone";

/** The dimensions whose values whoever runs the cluster chooses. */
export const clusterTextDimensions: ReadonlySet<Dimension> = new Set([
  "name",
  "resource",
  "priorityLevel",
  "flowSchema",
  "operation",
  "zone",
]);

/**
 * When a value is worth a look. `above` means higher is worse. A metric without thresholds is
 * shown but never coloured.
 */
export interface Thresholds {
  readonly warning?: number;
  readonly critical?: number;
}

export interface CatalogEntry {
  readonly id: CatalogId;
  readonly component: ControlPlaneComponent;
  readonly kind: MetricKind;
  readonly unit: MetricUnit;
  readonly dimensions: readonly Dimension[];
  readonly title: string;
  readonly help: string;
  readonly thresholds?: Thresholds;
  /**
   * A stand-in for a metric that is out of reach on many clusters; the page labels it as such.
   */
  readonly standIn?: boolean;
}

const gib = 1024 ** 3;

const entries = [
  {
    id: "health.readyz",
    component: "health",
    kind: "status",
    unit: "",
    dimensions: [],
    title: "Readiness checks",
    help: "The API server's readiness checks (/readyz?verbose). A failing check means it does not serve traffic.",
  },
  {
    id: "health.livez",
    component: "health",
    kind: "status",
    unit: "",
    dimensions: [],
    title: "Liveness checks",
    help: "The API server's liveness checks (/livez?verbose). A failing check gets the API server restarted.",
  },
  {
    id: "health.leases",
    component: "health",
    kind: "status",
    unit: "",
    dimensions: [],
    title: "Leader leases",
    help: "Whether the scheduler's and the controller manager's leader leases are renewed: a lease that is not renewed means no leader is working.",
  },
  {
    id: "apiserver.requestRate",
    component: "apiserver",
    kind: "rate",
    unit: "req/s",
    dimensions: ["verb", "codeClass"],
    title: "Requests",
    help: "Requests the API server answered per second.",
  },
  {
    id: "apiserver.errorRatio",
    component: "apiserver",
    kind: "ratio",
    unit: "",
    dimensions: ["verb"],
    title: "Server errors",
    help: "The share of requests answered with a 5xx status.",
    thresholds: { warning: 0.01, critical: 0.05 },
  },
  {
    id: "apiserver.throttleRate",
    component: "apiserver",
    kind: "rate",
    unit: "req/s",
    dimensions: [],
    title: "Throttled requests",
    help: "Requests refused with 429 Too Many Requests per second, by flow control or by the in-flight limits.",
    thresholds: { warning: 0.1, critical: 5 },
  },
  {
    id: "apiserver.latencyP50",
    component: "apiserver",
    kind: "quantile",
    unit: "s",
    dimensions: ["verb"],
    title: "Latency p50",
    help: "The median time to answer a request, without WATCH and CONNECT, which last as long as the client keeps them.",
  },
  {
    id: "apiserver.latencyP99",
    component: "apiserver",
    kind: "quantile",
    unit: "s",
    dimensions: ["verb"],
    title: "Latency p99",
    help: "The 99th percentile of the time to answer a request, without WATCH and CONNECT.",
    thresholds: { warning: 1, critical: 5 },
  },
  {
    id: "apiserver.inflight",
    component: "apiserver",
    kind: "gauge",
    unit: "req",
    dimensions: ["requestKind"],
    title: "In flight",
    help: "Requests being served right now, read-only and mutating.",
  },
  {
    id: "apiserver.longRunning",
    component: "apiserver",
    kind: "gauge",
    unit: "req",
    dimensions: ["verb"],
    title: "Long-running requests",
    help: "Open long-running requests, watches for the most part.",
  },
  {
    id: "apiserver.watchEventRate",
    component: "apiserver",
    kind: "rate",
    unit: "ev/s",
    dimensions: ["resource"],
    title: "Watch events",
    help: "Events sent to watchers per second, by resource.",
  },
  {
    id: "apf.inQueue",
    component: "flowcontrol",
    kind: "gauge",
    unit: "req",
    dimensions: ["priorityLevel"],
    title: "Queued",
    help: "Requests waiting in API Priority and Fairness queues, by priority level.",
    thresholds: { warning: 10, critical: 100 },
  },
  {
    id: "apf.rejectedRate",
    component: "flowcontrol",
    kind: "rate",
    unit: "req/s",
    dimensions: ["priorityLevel", "reason"],
    title: "Rejected",
    help: "Requests flow control rejected per second: queue full, time-out in the queue, or cancelled.",
    thresholds: { warning: 0.01, critical: 1 },
  },
  {
    id: "apf.waitP99",
    component: "flowcontrol",
    kind: "quantile",
    unit: "s",
    dimensions: ["priorityLevel"],
    title: "Queue wait p99",
    help: "The 99th percentile of the time requests waited in a queue before they ran.",
    thresholds: { warning: 1, critical: 5 },
  },
  {
    id: "apf.executingSeats",
    component: "flowcontrol",
    kind: "gauge",
    unit: "seats",
    dimensions: ["priorityLevel"],
    title: "Seats in use",
    help: "The concurrency seats occupied by running requests, by priority level.",
  },
  {
    id: "apf.seatLimit",
    component: "flowcontrol",
    kind: "gauge",
    unit: "seats",
    dimensions: ["priorityLevel"],
    title: "Seat limit",
    help: "The concurrency seats each priority level is entitled to.",
  },
  {
    id: "storage.dbSizeBytes",
    component: "storage",
    kind: "gauge",
    unit: "bytes",
    dimensions: [],
    title: "Database size",
    help: "The size of the storage database file. etcd refuses writes when it reaches its quota, 2 GiB by default.",
    thresholds: { warning: 1.6 * gib, critical: 7 * gib },
  },
  {
    id: "storage.dbInUseBytes",
    component: "storage",
    kind: "gauge",
    unit: "bytes",
    dimensions: [],
    title: "Database in use",
    help: "The part of the database file holding live data; the rest is reclaimed by defragmentation.",
  },
  {
    id: "storage.dbUsagePercent",
    component: "storage",
    kind: "gauge",
    unit: "percent",
    dimensions: [],
    title: "Database usage",
    help: "The database size as a share of its quota.",
    thresholds: { warning: 80, critical: 95 },
  },
  {
    id: "storage.objects",
    component: "storage",
    kind: "gauge",
    unit: "objects",
    dimensions: ["resource"],
    title: "Stored objects",
    help: "Objects stored, by resource.",
  },
  {
    id: "storage.requestLatencyP99",
    component: "storage",
    kind: "quantile",
    unit: "s",
    dimensions: ["operation"],
    title: "Storage latency p99",
    help: "The 99th percentile of the API server's requests to its storage, by operation.",
    thresholds: { warning: 0.5, critical: 2 },
  },
  {
    id: "etcd.hasLeader",
    component: "storage",
    kind: "gauge",
    unit: "",
    dimensions: [],
    title: "etcd has a leader",
    help: "1 while the etcd member has a leader; 0 means etcd cannot serve writes.",
  },
  {
    id: "etcd.leaderChanges",
    component: "storage",
    kind: "rate",
    unit: "/h",
    dimensions: [],
    title: "etcd leader changes",
    help: "Leader elections per hour; frequent ones point at slow disks or a network problem between members.",
  },
  {
    id: "scheduler.pendingPods",
    component: "scheduler",
    kind: "gauge",
    unit: "pods",
    dimensions: ["queue"],
    title: "Pending pods",
    help: "Pods in the scheduler's queues.",
  },
  {
    id: "scheduler.attemptRate",
    component: "scheduler",
    kind: "rate",
    unit: "/s",
    dimensions: ["result"],
    title: "Scheduling attempts",
    help: "Attempts to schedule a pod per second, by result.",
  },
  {
    id: "scheduler.attemptLatencyP99",
    component: "scheduler",
    kind: "quantile",
    unit: "s",
    dimensions: [],
    title: "Attempt latency p99",
    help: "The 99th percentile of the time one scheduling attempt takes.",
  },
  {
    id: "scheduler.unscheduledPods",
    component: "scheduler",
    kind: "gauge",
    unit: "pods",
    dimensions: [],
    title: "Unscheduled pods",
    help: "Pending pods with no node, from the API. Not the scheduler's own queue, but every cluster can answer it.",
    thresholds: { warning: 10, critical: 100 },
    standIn: true,
  },
  {
    id: "kcm.workqueueDepth",
    component: "controller-manager",
    kind: "gauge",
    unit: "items",
    dimensions: ["name"],
    title: "Work queue depth",
    help: "Items waiting in each of the controller manager's work queues.",
  },
  {
    id: "kcm.workqueueLatencyP99",
    component: "controller-manager",
    kind: "quantile",
    unit: "s",
    dimensions: ["name"],
    title: "Queue latency p99",
    help: "The 99th percentile of the time items wait in a work queue.",
  },
  {
    id: "kcm.workqueueAddRate",
    component: "controller-manager",
    kind: "rate",
    unit: "/s",
    dimensions: ["name"],
    title: "Work queue adds",
    help: "Items added to each work queue per second.",
  },
  {
    id: "kcm.nodeEvictionRate",
    component: "controller-manager",
    kind: "rate",
    unit: "/h",
    dimensions: ["zone"],
    title: "Node evictions",
    help: "Pods evicted from unhealthy nodes per hour, by zone.",
  },
  {
    id: "webhooks.latencyP99",
    component: "webhooks",
    kind: "quantile",
    unit: "s",
    dimensions: ["name", "webhookType"],
    title: "Webhook latency p99",
    help: "The 99th percentile of the time each admission webhook takes to answer.",
    thresholds: { warning: 1, critical: 5 },
  },
  {
    id: "webhooks.requestRate",
    component: "webhooks",
    kind: "rate",
    unit: "req/s",
    dimensions: ["name", "webhookType", "rejected"],
    title: "Webhook calls",
    help: "Calls to each admission webhook per second.",
  },
  {
    id: "webhooks.rejectionRate",
    component: "webhooks",
    kind: "rate",
    unit: "req/s",
    dimensions: ["name", "webhookType", "errorType"],
    title: "Webhook rejections",
    help: "Requests each admission webhook rejected or failed per second.",
  },
  {
    id: "resources.apiserverCpuPercent",
    component: "resources",
    kind: "gauge",
    unit: "percent",
    dimensions: [],
    title: "API server CPU",
    help: "The API server's CPU use, as a share of what the platform gives it.",
  },
  {
    id: "resources.apiserverMemoryPercent",
    component: "resources",
    kind: "gauge",
    unit: "percent",
    dimensions: [],
    title: "API server memory",
    help: "The API server's memory use, as a share of what the platform gives it.",
  },
  {
    id: "resources.etcdCpuPercent",
    component: "resources",
    kind: "gauge",
    unit: "percent",
    dimensions: [],
    title: "etcd CPU",
    help: "etcd's CPU use, as a share of what the platform gives it.",
  },
  {
    id: "resources.etcdMemoryPercent",
    component: "resources",
    kind: "gauge",
    unit: "percent",
    dimensions: [],
    title: "etcd memory",
    help: "etcd's memory use, as a share of what the platform gives it.",
  },
] as const satisfies readonly (Omit<CatalogEntry, "id"> & { readonly id: string })[];

export type CatalogId = (typeof entries)[number]["id"];

/** Every metric of the catalog, in the order the page and the AI tool show them. */
export const catalog: readonly CatalogEntry[] = entries;

export const catalogIds: readonly CatalogId[] = catalog.map((entry) => entry.id);

const byId = new Map<string, CatalogEntry>(catalog.map((entry) => [entry.id, entry]));

export const isCatalogId = (id: string): id is CatalogId => byId.has(id);

export const catalogEntry = (id: CatalogId): CatalogEntry => byId.get(id)!;

export const catalogOfComponent = (component: ControlPlaneComponent) =>
  catalog.filter((entry) => entry.component === component);
