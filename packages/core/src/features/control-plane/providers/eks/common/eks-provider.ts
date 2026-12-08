/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { genericSources } from "../../generic/common/generic-mappings";
import { genericPermissions } from "../../generic/common/generic-permissions";
import { detectEks } from "./eks-detection";
import {
  cloudwatchSource,
  describeClusterPermission,
  getMetricDataPermission,
  kcmPermission,
  kcmSource,
  kshPermission,
  kshSource,
  listMetricsPermission,
} from "./eks-sources";

import type { ControlPlaneProvider } from "../../../common/provider";

const noEtcd = "EKS runs etcd for the cluster and does not let anyone reach it.";
const noLoad = "EKS does not report the load of the control plane itself.";

/**
 * Amazon EKS: the generic Kubernetes API sources, the scheduler's and controller manager's metrics
 * that EKS serves through the API (no cloud credentials), and CloudWatch for history.
 */
export const eksProvider: ControlPlaneProvider = {
  id: "eks",
  name: "Amazon EKS",
  badge: "EKS",
  preview: true,
  cloud: "aws",
  detect: detectEks,
  sources: [...genericSources, kshSource, kcmSource, cloudwatchSource],
  notExposed: {
    "storage.dbUsagePercent": "EKS does not publish the database's quota.",
    "etcd.hasLeader": noEtcd,
    "etcd.leaderChanges": noEtcd,
    "resources.apiserverCpuPercent": noLoad,
    "resources.apiserverMemoryPercent": noLoad,
    "resources.etcdCpuPercent": noLoad,
    "resources.etcdMemoryPercent": noLoad,
  },
  permissions: [
    ...genericPermissions,
    kshPermission,
    kcmPermission,
    describeClusterPermission,
    getMetricDataPermission,
    listMetricsPermission,
  ],
  docs: [
    {
      title: "Fetch control plane raw metrics in Prometheus format",
      url: "https://docs.aws.amazon.com/eks/latest/userguide/view-raw-metrics.html",
    },
    {
      title: "Monitor cluster data with Amazon CloudWatch",
      url: "https://docs.aws.amazon.com/eks/latest/userguide/cloudwatch.html",
    },
    {
      title: "Observability dashboard",
      url: "https://docs.aws.amazon.com/eks/latest/userguide/observability-dashboard.html",
    },
    {
      title: "aws eks update-kubeconfig",
      url: "https://docs.aws.amazon.com/cli/latest/reference/eks/update-kubeconfig.html",
    },
  ],
};
