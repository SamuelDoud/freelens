/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { genericSources } from "../../generic/common/generic-mappings";
import { genericPermissions } from "../../generic/common/generic-permissions";
import { detectEks } from "./eks-detection";

import type { ControlPlaneProvider } from "../../../common/provider";

const fromKshPath =
  "EKS serves the scheduler's metrics at /apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics (1.28 and later), which this version of Freelens does not read yet.";
const fromKcmPath =
  "EKS serves the controller manager's metrics at /apis/metrics.eks.amazonaws.com/v1/kcm/container/metrics (1.28 and later), which this version of Freelens does not read yet.";
const noEtcd = "EKS runs etcd for the cluster and does not let anyone reach it.";
const noLoad = "EKS does not report the load of the control plane itself.";

/**
 * Amazon EKS. The Kubernetes API sources are the generic ones; the metrics paths of
 * metrics.eks.amazonaws.com, CloudWatch and the identity check come with cloud integration.
 */
export const eksProvider: ControlPlaneProvider = {
  id: "eks",
  name: "Amazon EKS",
  badge: "EKS",
  preview: true,
  cloud: "aws",
  detect: detectEks,
  sources: genericSources,
  notExposed: {
    "storage.dbInUseBytes":
      "EKS publishes it to CloudWatch (etcd_mvcc_db_total_size_in_use_in_bytes), which this version of Freelens does not read yet.",
    "storage.dbUsagePercent": "EKS does not publish the database's quota.",
    "etcd.hasLeader": noEtcd,
    "etcd.leaderChanges": noEtcd,
    "scheduler.pendingPods": fromKshPath,
    "scheduler.attemptRate": fromKshPath,
    "scheduler.attemptLatencyP99": fromKshPath,
    "kcm.workqueueDepth": fromKcmPath,
    "kcm.workqueueLatencyP99": fromKcmPath,
    "kcm.workqueueAddRate": fromKcmPath,
    "kcm.nodeEvictionRate": fromKcmPath,
    "resources.apiserverCpuPercent": noLoad,
    "resources.apiserverMemoryPercent": noLoad,
    "resources.etcdCpuPercent": noLoad,
    "resources.etcdMemoryPercent": noLoad,
  },
  permissions: genericPermissions,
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
