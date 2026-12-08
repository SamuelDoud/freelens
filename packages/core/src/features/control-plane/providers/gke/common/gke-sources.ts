/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cloudOperationById } from "../../../../cloud/common/operations";

import type { CatalogId } from "../../../common/catalog";
import type { PermissionRequirement, PromqlMapping, SourceDefinition } from "../../../common/provider";

export const clusterViewerPermission: PermissionRequirement = {
  kind: "cloud",
  cloud: "gcp",
  action: "container.clusters.get",
  for: "the identity check, and which control-plane metrics are on (roles/container.clusterViewer)",
};

export const monitoringViewerPermission: PermissionRequirement = {
  kind: "cloud",
  cloud: "gcp",
  action: "monitoring.timeSeries.list",
  for: "control-plane history from the PromQL API of Cloud Monitoring (roles/monitoring.viewer)",
  billed: true,
};

/** The control-plane component of GKE's `enableComponents` that publishes a metric. */
export type GkeComponent = "APISERVER" | "SCHEDULER" | "CONTROLLER_MANAGER";

export const gkeComponentOf = (id: CatalogId): GkeComponent =>
  id.startsWith("scheduler.") ? "SCHEDULER" : id.startsWith("kcm.") ? "CONTROLLER_MANAGER" : "APISERVER";

/** The command that turns GKE's control-plane metrics on, as the guide gives it. */
export const gkeEnableMetricsCommand = (cluster: string, location: string) =>
  `gcloud container clusters update ${cluster} --location=${location} --monitoring=SYSTEM,API_SERVER,SCHEDULER,CONTROLLER_MANAGER`;

export const gkeMetricsCost =
  "The cluster's project is billed for the samples as Managed Service for Prometheus ingestion.";

/**
 * The series of the cluster, on GKE's `prometheus_target` resource. `{{cluster}}`, `{{location}}`
 * and `{{window}}` are filled and escaped by the runner.
 */
const of = (metric: string, extra = "") => `${metric}{cluster="{{cluster}}",location="{{location}}"${extra}}`;

const notLongRunning = ',verb!~"WATCH|CONNECT"';

const promql = (query: string, options: Pick<PromqlMapping, "dimensions" | "total"> = {}): PromqlMapping => ({
  kind: "promql",
  query,
  ...options,
});

const quantile = (q: number, bucket: string, by: string, extra = "") =>
  `histogram_quantile(${q}, sum by (${by}le) (rate(${of(bucket, extra)}[{{window}}])))`;

const gcmMappings: Partial<Record<CatalogId, PromqlMapping>> = {
  "apiserver.requestRate": promql(`sum by (code) (rate(${of("apiserver_request_total")}[{{window}}]))`, {
    dimensions: { codeClass: "code" },
  }),
  "apiserver.errorRatio": promql(
    `sum(rate(${of("apiserver_request_total", ',code=~"5.."')}[{{window}}])) / sum(rate(${of("apiserver_request_total")}[{{window}}]))`,
  ),
  "apiserver.throttleRate": promql(`sum(rate(${of("apiserver_request_total", ',code="429"')}[{{window}}]))`),
  "apiserver.latencyP50": promql(quantile(0.5, "apiserver_request_duration_seconds_bucket", "verb, ", notLongRunning), {
    dimensions: { verb: "verb" },
    total: "max",
  }),
  "apiserver.latencyP99": promql(
    quantile(0.99, "apiserver_request_duration_seconds_bucket", "verb, ", notLongRunning),
    {
      dimensions: { verb: "verb" },
      total: "max",
    },
  ),
  "apiserver.inflight": promql(`sum by (request_kind) (${of("apiserver_current_inflight_requests")})`, {
    dimensions: { requestKind: "request_kind" },
  }),
  "apiserver.longRunning": promql(`sum(${of("apiserver_longrunning_requests")})`),
  "apiserver.watchEventRate": promql(`sum(rate(${of("apiserver_watch_events_total")}[{{window}}]))`),
  "apf.inQueue": promql(`sum by (priority_level) (${of("apiserver_flowcontrol_current_inqueue_requests")})`, {
    dimensions: { priorityLevel: "priority_level" },
  }),
  "apf.rejectedRate": promql(
    `sum by (priority_level) (rate(${of("apiserver_flowcontrol_rejected_requests_total")}[{{window}}]))`,
    { dimensions: { priorityLevel: "priority_level" } },
  ),
  "apf.waitP99": promql(quantile(0.99, "apiserver_flowcontrol_request_wait_duration_seconds_bucket", "")),
  "apf.executingSeats": promql(`sum by (priority_level) (${of("apiserver_flowcontrol_current_executing_seats")})`, {
    dimensions: { priorityLevel: "priority_level" },
  }),
  "apf.seatLimit": promql(`sum by (priority_level) (${of("apiserver_flowcontrol_nominal_limit_seats")})`, {
    dimensions: { priorityLevel: "priority_level" },
  }),
  "storage.dbSizeBytes": promql(`max(${of("apiserver_storage_size_bytes")})`),
  "storage.objects": promql(`max by (resource) (${of("apiserver_storage_objects")})`, {
    dimensions: { resource: "resource" },
  }),
  "webhooks.latencyP99": promql(
    quantile(0.99, "apiserver_admission_webhook_admission_duration_seconds_bucket", "name, "),
    {
      dimensions: { name: "name" },
      total: "max",
    },
  ),
  "scheduler.pendingPods": promql(`sum by (queue) (${of("scheduler_pending_pods")})`, {
    dimensions: { queue: "queue" },
  }),
  "scheduler.attemptRate": promql(`sum by (result) (rate(${of("scheduler_schedule_attempts_total")}[{{window}}]))`, {
    dimensions: { result: "result" },
  }),
  "scheduler.attemptLatencyP99": promql(quantile(0.99, "scheduler_scheduling_attempt_duration_seconds_bucket", "")),
  "kcm.nodeEvictionRate": promql(`sum by (zone) (rate(${of("node_collector_evictions_total")}[{{window}}]))`, {
    dimensions: { zone: "zone" },
  }),
};

const query = cloudOperationById.get("monitoring.prometheus.query")!;

/**
 * The control-plane metrics GKE exports to Cloud Monitoring, read through its PromQL API for the
 * page's time ranges. They are there only when the cluster's owner turned them on; reading them is
 * billed by the number of series returned, and every query is grouped to return a few.
 */
export const gcmSource: SourceDefinition = {
  id: "cloud-monitoring",
  kind: "gcm-promql",
  role: "history",
  requires: {
    permissions: [clusterViewerPermission, monitoringViewerPermission],
    cloud: "gcp",
    feature: "history",
  },
  cost: { unit: "series", usdPerUnit: query.billing!.usdPerUnit, unitsPerRefresh: 60 },
  cadence: { historyRefreshSeconds: 120 },
  mappings: gcmMappings,
};
