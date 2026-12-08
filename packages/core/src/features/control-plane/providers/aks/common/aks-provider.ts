/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { genericSources } from "../../generic/common/generic-mappings";
import { genericPermissions } from "../../generic/common/generic-permissions";
import { detectAks } from "./aks-detection";

import type { ControlPlaneProvider } from "../../../common/provider";

const fromAzureMonitor =
  "AKS publishes it as an Azure Monitor platform metric, which this version of Freelens does not read.";
const fromManagedPrometheus =
  "AKS publishes it through Azure Monitor managed Prometheus once control-plane metrics are turned on, which this version of Freelens does not read.";
const noEtcd = "AKS runs etcd for the cluster and does not let anyone reach it.";

/** Azure AKS: detection and the Kubernetes API sources; Azure Monitor is not read. */
export const aksProvider: ControlPlaneProvider = {
  id: "aks",
  name: "Azure AKS",
  badge: "AKS",
  preview: true,
  cloud: "azure",
  detect: detectAks,
  sources: genericSources,
  notExposed: {
    "storage.dbInUseBytes": noEtcd,
    "storage.dbUsagePercent": fromAzureMonitor,
    "etcd.hasLeader": noEtcd,
    "etcd.leaderChanges": noEtcd,
    "scheduler.pendingPods": fromManagedPrometheus,
    "scheduler.attemptRate": fromManagedPrometheus,
    "scheduler.attemptLatencyP99": fromManagedPrometheus,
    "kcm.workqueueDepth": fromManagedPrometheus,
    "kcm.workqueueLatencyP99": fromManagedPrometheus,
    "kcm.workqueueAddRate": fromManagedPrometheus,
    "kcm.nodeEvictionRate": fromManagedPrometheus,
    "resources.apiserverCpuPercent": fromAzureMonitor,
    "resources.apiserverMemoryPercent": fromAzureMonitor,
    "resources.etcdCpuPercent": fromAzureMonitor,
    "resources.etcdMemoryPercent": fromAzureMonitor,
  },
  permissions: genericPermissions,
  docs: [
    {
      title: "Supported metrics for managedClusters",
      url: "https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-containerservice-managedclusters-metrics",
    },
    {
      title: "Monitor the control plane with managed Prometheus",
      url: "https://learn.microsoft.com/en-us/azure/aks/control-plane-metrics-monitor",
    },
    { title: "kubelogin authentication", url: "https://learn.microsoft.com/en-us/azure/aks/kubelogin-authentication" },
  ],
};
