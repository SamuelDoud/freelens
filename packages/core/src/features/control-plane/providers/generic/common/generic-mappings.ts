/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import {
  apfDumpPermission,
  healthPermission,
  leasesPermission,
  metricsPermission,
  nodesPermission,
  podsPermission,
  webhookConfigurationsPermission,
} from "./generic-permissions";

import type { CatalogId } from "../../../common/catalog";
import type { SourceDefinition } from "../../../common/provider";

const notLongRunning = [{ label: "verb", notIn: ["WATCH", "CONNECT"] }];

/** `GET /metrics` of the API server. */
export const apiserverSource: SourceDefinition = {
  id: "apiserver",
  kind: "k8s-prometheus",
  role: "live",
  path: "/metrics",
  format: "prometheus",
  requires: { permissions: [metricsPermission] },
  cadence: { liveSeconds: 15 },
  mappings: {
    "apiserver.requestRate": {
      kind: "prom",
      families: ["apiserver_request_total"],
      derive: "rate",
      dimensions: { verb: "verb", codeClass: "code" },
    },
    "apiserver.errorRatio": {
      kind: "prom",
      families: ["apiserver_request_total"],
      derive: "ratio",
      dimensions: { verb: "verb" },
      numerator: [{ label: "code", pattern: "5\\d\\d" }],
    },
    "apiserver.throttleRate": {
      kind: "prom",
      families: ["apiserver_request_total"],
      derive: "rate",
      filter: [{ label: "code", in: ["429"] }],
    },
    "apiserver.latencyP50": {
      kind: "prom",
      families: ["apiserver_request_duration_seconds"],
      derive: "quantile",
      quantile: 0.5,
      dimensions: { verb: "verb" },
      filter: notLongRunning,
    },
    "apiserver.latencyP99": {
      kind: "prom",
      families: ["apiserver_request_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
      dimensions: { verb: "verb" },
      filter: notLongRunning,
    },
    "apiserver.inflight": {
      kind: "prom",
      families: ["apiserver_current_inflight_requests"],
      derive: "gauge",
      dimensions: { requestKind: "request_kind" },
    },
    "apiserver.longRunning": {
      kind: "prom",
      families: ["apiserver_longrunning_requests", "apiserver_longrunning_gauge"],
      derive: "gauge",
      dimensions: { verb: "verb" },
    },
    "apiserver.watchEventRate": {
      kind: "prom",
      families: ["apiserver_watch_events_total"],
      derive: "rate",
      dimensions: { resource: ["resource", "group"] },
    },
    "apf.inQueue": {
      kind: "prom",
      families: ["apiserver_flowcontrol_current_inqueue_requests"],
      derive: "gauge",
      dimensions: { priorityLevel: "priority_level" },
    },
    "apf.rejectedRate": {
      kind: "prom",
      families: ["apiserver_flowcontrol_rejected_requests_total"],
      derive: "rate",
      dimensions: { priorityLevel: "priority_level", reason: "reason" },
      zeroWhenAbsent: "apiserver_flowcontrol_nominal_limit_seats",
    },
    "apf.waitP99": {
      kind: "prom",
      families: ["apiserver_flowcontrol_request_wait_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
      dimensions: { priorityLevel: "priority_level" },
    },
    "apf.executingSeats": {
      kind: "prom",
      families: ["apiserver_flowcontrol_current_executing_seats"],
      derive: "gauge",
      dimensions: { priorityLevel: "priority_level" },
    },
    "apf.seatLimit": {
      kind: "prom",
      families: ["apiserver_flowcontrol_nominal_limit_seats"],
      derive: "gauge",
      dimensions: { priorityLevel: "priority_level" },
    },
    "storage.dbSizeBytes": {
      kind: "prom",
      // Renamed twice upstream: 1.28 and later, then 1.26 and 1.27, then earlier.
      families: [
        "apiserver_storage_size_bytes",
        "apiserver_storage_db_total_size_in_bytes",
        "etcd_db_total_size_in_bytes",
      ],
      derive: "gauge",
      aggregate: "max",
    },
    "storage.objects": {
      kind: "prom",
      families: ["apiserver_resource_objects", "apiserver_storage_objects", "etcd_object_counts"],
      derive: "gauge",
      dimensions: { resource: ["resource", "group"] },
    },
    "storage.requestLatencyP99": {
      kind: "prom",
      families: ["etcd_request_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
      dimensions: { operation: "operation" },
    },
    "webhooks.latencyP99": {
      kind: "prom",
      families: ["apiserver_admission_webhook_admission_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
      dimensions: { name: "name", webhookType: "type" },
      zeroWhenAbsent: true,
    },
    "webhooks.requestRate": {
      kind: "prom",
      families: ["apiserver_admission_webhook_request_total"],
      derive: "rate",
      dimensions: { name: "name", webhookType: "type", rejected: "rejected" },
      zeroWhenAbsent: true,
    },
    "webhooks.rejectionRate": {
      kind: "prom",
      families: ["apiserver_admission_webhook_rejection_count"],
      derive: "rate",
      dimensions: { name: "name", webhookType: "type", errorType: "error_type" },
      zeroWhenAbsent: true,
    },
  },
};

/** `GET /livez?verbose` and `GET /readyz?verbose`. */
export const healthSource: SourceDefinition = {
  id: "health",
  kind: "k8s-health",
  role: "live",
  requires: { permissions: [healthPermission] },
  cadence: { liveSeconds: 15 },
  mappings: {
    "health.readyz": { kind: "health", endpoint: "readyz" },
    "health.livez": { kind: "health", endpoint: "livez" },
  },
};

/** Leader leases and unscheduled pods by bounded reads, and the webhook configurations. */
export const objectsSource: SourceDefinition = {
  id: "objects",
  kind: "k8s-objects",
  role: "live",
  requires: {
    permissions: [leasesPermission, podsPermission, webhookConfigurationsPermission, nodesPermission],
  },
  cadence: { liveSeconds: 15 },
  mappings: {
    "health.leases": { kind: "objects", query: "leader-leases" },
    "scheduler.unscheduledPods": { kind: "objects", query: "unscheduled-pods" },
  },
};

/** The flow-control dump, read only when the API server's metrics lack flow control. */
export const apfDumpSource: SourceDefinition = {
  id: "apf-dump",
  kind: "k8s-prometheus",
  role: "live",
  path: "/debug/api_priority_and_fairness/dump_priority_levels",
  format: "apf-csv",
  fallback: true,
  requires: { permissions: [apfDumpPermission] },
  cadence: { liveSeconds: 15 },
  mappings: {
    "apf.inQueue": { kind: "apf-dump", column: "WaitingRequests", derive: "gauge" },
    "apf.rejectedRate": { kind: "apf-dump", column: "RejectedRequests", derive: "rate" },
  },
};

/** The Kubernetes API sources every provider starts from. */
export const genericSources: readonly SourceDefinition[] = [
  apiserverSource,
  healthSource,
  objectsSource,
  apfDumpSource,
];

const schedulerOutOfReach =
  "The scheduler serves its metrics on port 10259 of its own host, which kubeadm binds to 127.0.0.1, so the API server cannot reach them. Unscheduled pods and the leader lease stand in. A Prometheus that scrapes the scheduler can show them.";

const controllerManagerOutOfReach =
  "The controller manager serves its metrics on port 10257 of its own host, which kubeadm binds to 127.0.0.1, so the API server cannot reach them. Its leader lease stands in. A Prometheus that scrapes the controller manager can show them.";

const etcdOutOfReach =
  "etcd serves its own metrics on the control-plane hosts (127.0.0.1:2381 on kubeadm), which the Kubernetes API cannot reach. A Prometheus that scrapes etcd can show them.";

/** What the Kubernetes API alone cannot give, and why. */
export const genericNotExposed: Partial<Record<CatalogId, string>> = {
  "storage.dbInUseBytes": "The API server reports the database's size, not the part of it in use. " + etcdOutOfReach,
  "storage.dbUsagePercent": "The API server does not know the database's quota. " + etcdOutOfReach,
  "etcd.hasLeader": etcdOutOfReach,
  "etcd.leaderChanges": etcdOutOfReach,
  "scheduler.pendingPods": schedulerOutOfReach,
  "scheduler.attemptRate": schedulerOutOfReach,
  "scheduler.attemptLatencyP99": schedulerOutOfReach,
  "kcm.workqueueDepth": controllerManagerOutOfReach,
  "kcm.workqueueLatencyP99": controllerManagerOutOfReach,
  "kcm.workqueueAddRate": controllerManagerOutOfReach,
  "kcm.nodeEvictionRate": controllerManagerOutOfReach,
  "resources.apiserverCpuPercent": "Only platforms that report the load of the control plane itself have it.",
  "resources.apiserverMemoryPercent": "Only platforms that report the load of the control plane itself have it.",
  "resources.etcdCpuPercent": "Only platforms that report the load of the control plane itself have it.",
  "resources.etcdMemoryPercent": "Only platforms that report the load of the control plane itself have it.",
};

export const genericDocs = [
  {
    title: "Metrics for Kubernetes system components",
    url: "https://kubernetes.io/docs/concepts/cluster-administration/system-metrics/",
  },
  { title: "Kubernetes metrics reference", url: "https://kubernetes.io/docs/reference/instrumentation/metrics/" },
  { title: "Kubernetes API health endpoints", url: "https://kubernetes.io/docs/reference/using-api/health-checks/" },
  {
    title: "API Priority and Fairness: debugging",
    url: "https://kubernetes.io/docs/reference/debug-cluster/flow-control/",
  },
  {
    title: "Default roles (system:monitoring)",
    url: "https://kubernetes.io/docs/reference/access-authn-authz/rbac/",
  },
  { title: "Ports and protocols", url: "https://kubernetes.io/docs/reference/networking/ports-and-protocols/" },
  { title: "etcd monitoring", url: "https://etcd.io/docs/v3.5/op-guide/monitoring/" },
] as const;
