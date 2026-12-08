/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cloudOperationById } from "../../../../cloud/common/operations";

import type { CatalogId } from "../../../common/catalog";
import type { CloudWatchMapping, PermissionRequirement, SourceDefinition } from "../../../common/provider";

export const kshPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { apiGroups: ["metrics.eks.amazonaws.com"], resources: ["ksh/metrics"], verbs: ["get"] },
  for: "the scheduler's metrics, which EKS serves through the API",
};

export const kcmPermission: PermissionRequirement = {
  kind: "rbac",
  rule: { apiGroups: ["metrics.eks.amazonaws.com"], resources: ["kcm/metrics"], verbs: ["get"] },
  for: "the controller manager's metrics, which EKS serves through the API",
};

export const describeClusterPermission: PermissionRequirement = {
  kind: "cloud",
  cloud: "aws",
  action: "eks:DescribeCluster",
  for: "the identity check: the cluster's endpoint must be the kubeconfig's",
};

export const getMetricDataPermission: PermissionRequirement = {
  kind: "cloud",
  cloud: "aws",
  action: "cloudwatch:GetMetricData",
  for: "control-plane history",
  billed: true,
};

export const listMetricsPermission: PermissionRequirement = {
  kind: "cloud",
  cloud: "aws",
  action: "cloudwatch:ListMetrics",
  for: "which control-plane metrics the cluster publishes",
  billed: true,
};

/** `GET /apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics`: the scheduler's own metrics, no cloud credentials. */
export const kshSource: SourceDefinition = {
  id: "ksh",
  kind: "k8s-prometheus",
  role: "live",
  path: "/apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics",
  format: "prometheus",
  requires: { permissions: [kshPermission], minimumVersion: "1.28" },
  cadence: { liveSeconds: 15 },
  mappings: {
    "scheduler.pendingPods": {
      kind: "prom",
      families: ["scheduler_pending_pods"],
      derive: "gauge",
      dimensions: { queue: "queue" },
    },
    "scheduler.attemptRate": {
      kind: "prom",
      families: ["scheduler_schedule_attempts_total"],
      derive: "rate",
      dimensions: { result: "result" },
      zeroWhenAbsent: true,
    },
    "scheduler.attemptLatencyP99": {
      kind: "prom",
      families: ["scheduler_scheduling_attempt_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
    },
  },
};

/** `GET /apis/metrics.eks.amazonaws.com/v1/kcm/container/metrics`: the controller manager's own metrics, no cloud credentials. */
export const kcmSource: SourceDefinition = {
  id: "kcm",
  kind: "k8s-prometheus",
  role: "live",
  path: "/apis/metrics.eks.amazonaws.com/v1/kcm/container/metrics",
  format: "prometheus",
  requires: { permissions: [kcmPermission], minimumVersion: "1.28" },
  cadence: { liveSeconds: 15 },
  mappings: {
    "kcm.workqueueDepth": {
      kind: "prom",
      families: ["workqueue_depth"],
      derive: "gauge",
      dimensions: { name: "name" },
    },
    "kcm.workqueueLatencyP99": {
      kind: "prom",
      families: ["workqueue_queue_duration_seconds"],
      derive: "quantile",
      quantile: 0.99,
      dimensions: { name: "name" },
    },
    "kcm.workqueueAddRate": {
      kind: "prom",
      families: ["workqueue_adds_total"],
      derive: "rate",
      dimensions: { name: "name" },
    },
    "kcm.nodeEvictionRate": {
      kind: "prom",
      families: ["node_collector_evictions_total"],
      derive: "rate",
      dimensions: { zone: "zone" },
      zeroWhenAbsent: true,
    },
  },
};

const eksMetrics = (
  derive: CloudWatchMapping["derive"],
  statistic: CloudWatchMapping["statistic"],
  metrics: CloudWatchMapping["metrics"],
  options: Pick<CloudWatchMapping, "alternatives" | "total"> = {},
): CloudWatchMapping => ({ kind: "cloudwatch", namespace: "AWS/EKS", statistic, derive, metrics, ...options });

const cloudwatchMappings: Partial<Record<CatalogId, CloudWatchMapping>> = {
  "apiserver.requestRate": eksMetrics("rate", "Sum", [
    { name: "apiserver_request_total" },
    { name: "apiserver_request_total_4XX", standsFor: { codeClass: "4xx" } },
    { name: "apiserver_request_total_5XX", standsFor: { codeClass: "5xx" } },
  ]),
  "apiserver.errorRatio": eksMetrics("ratio", "Sum", [
    { name: "apiserver_request_total_5XX" },
    { name: "apiserver_request_total" },
  ]),
  "apiserver.throttleRate": eksMetrics("rate", "Sum", [{ name: "apiserver_request_total_429" }]),
  "apiserver.latencyP99": eksMetrics(
    "gauge",
    "Average",
    ["GET", "LIST", "POST", "PUT", "PATCH", "DELETE"].map((verb) => ({
      name: `apiserver_request_duration_seconds_${verb}_P99`,
      standsFor: { verb },
    })),
    { total: "max" },
  ),
  "apiserver.inflight": eksMetrics("gauge", "Average", [
    { name: "apiserver_current_inflight_requests_MUTATING", standsFor: { requestKind: "mutating" } },
    { name: "apiserver_current_inflight_requests_READONLY", standsFor: { requestKind: "readOnly" } },
  ]),
  "apf.executingSeats": eksMetrics("gauge", "Average", [{ name: "apiserver_flowcontrol_current_executing_seats" }]),
  "scheduler.attemptRate": eksMetrics("rate", "Sum", [
    { name: "scheduler_schedule_attempts_total" },
    { name: "scheduler_schedule_attempts_SCHEDULED", standsFor: { result: "scheduled" } },
    { name: "scheduler_schedule_attempts_UNSCHEDULABLE", standsFor: { result: "unschedulable" } },
    { name: "scheduler_schedule_attempts_ERROR", standsFor: { result: "error" } },
  ]),
  "scheduler.pendingPods": eksMetrics("gauge", "Average", [
    { name: "scheduler_pending_pods" },
    { name: "scheduler_pending_pods_ACTIVEQ", standsFor: { queue: "active" } },
    { name: "scheduler_pending_pods_BACKOFF", standsFor: { queue: "backoff" } },
    { name: "scheduler_pending_pods_UNSCHEDULABLE", standsFor: { queue: "unschedulable" } },
    { name: "scheduler_pending_pods_GATED", standsFor: { queue: "gated" } },
  ]),
  "webhooks.requestRate": eksMetrics("rate", "Sum", [
    { name: "apiserver_admission_webhook_request_total_ADMIT", standsFor: { webhookType: "mutating" } },
    { name: "apiserver_admission_webhook_request_total_VALIDATING", standsFor: { webhookType: "validating" } },
  ]),
  "webhooks.rejectionRate": eksMetrics("rate", "Sum", [
    { name: "apiserver_admission_webhook_rejection_count_ADMIT", standsFor: { webhookType: "mutating" } },
    { name: "apiserver_admission_webhook_rejection_count_VALIDATING", standsFor: { webhookType: "validating" } },
  ]),
  "webhooks.latencyP99": eksMetrics(
    "gauge",
    "Average",
    [
      {
        name: "apiserver_admission_webhook_admission_duration_seconds_ADMIT_P99",
        standsFor: { webhookType: "mutating" },
      },
      {
        name: "apiserver_admission_webhook_admission_duration_seconds_VALIDATING_P99",
        standsFor: { webhookType: "validating" },
      },
    ],
    { total: "max" },
  ),
  // AWS's documents disagree on the name: the one the cluster publishes is read.
  "storage.dbSizeBytes": eksMetrics(
    "gauge",
    "Maximum",
    [{ name: "etcd_mvcc_db_total_size_in_bytes" }, { name: "apiserver_storage_size_bytes" }],
    { alternatives: true },
  ),
  "storage.dbInUseBytes": eksMetrics("gauge", "Maximum", [{ name: "etcd_mvcc_db_total_size_in_use_in_bytes" }]),
};

const getMetricData = cloudOperationById.get("cloudwatch:GetMetricData")!;

/**
 * CloudWatch's `AWS/EKS` namespace: the control-plane metrics EKS publishes for free (1.28 and
 * later), read for the page's time ranges. Reading them is billed per metric requested.
 */
export const cloudwatchSource: SourceDefinition = {
  id: "cloudwatch",
  kind: "cloudwatch",
  role: "history",
  requires: {
    permissions: [describeClusterPermission, getMetricDataPermission, listMetricsPermission],
    minimumVersion: "1.28",
    cloud: "aws",
    feature: "history",
  },
  cost: {
    unit: "metric",
    usdPerUnit: getMetricData.billing!.usdPerUnit,
    unitsPerRefresh: Object.values(cloudwatchMappings).reduce(
      (sum, mapping) => sum + (mapping.alternatives ? 1 : mapping.metrics.length),
      0,
    ),
  },
  cadence: { historyRefreshSeconds: 300 },
  mappings: cloudwatchMappings,
};
