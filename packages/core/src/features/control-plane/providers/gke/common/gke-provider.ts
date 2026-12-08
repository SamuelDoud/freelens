/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { genericSources } from "../../generic/common/generic-mappings";
import { genericPermissions } from "../../generic/common/generic-permissions";
import { detectGke } from "./gke-detection";
import { clusterViewerPermission, gcmSource, monitoringViewerPermission } from "./gke-sources";

import type { ControlPlaneProvider } from "../../../common/provider";

const noStorage = "GKE stores the cluster's state in etcd or in Spanner, and lets no one reach either.";
const noWorkQueues = "GKE does not export the controller manager's work queues.";
const noLoad = "GKE does not report the load of the control plane itself.";

/**
 * Google GKE: the generic Kubernetes API sources, and Cloud Monitoring for history and for the
 * scheduler, which GKE serves nowhere else.
 */
export const gkeProvider: ControlPlaneProvider = {
  id: "gke",
  name: "Google GKE",
  badge: "GKE",
  preview: true,
  cloud: "gcp",
  detect: detectGke,
  sources: [...genericSources, gcmSource],
  notExposed: {
    "storage.dbInUseBytes": noStorage,
    "storage.dbUsagePercent": noStorage,
    "etcd.hasLeader": noStorage,
    "etcd.leaderChanges": noStorage,
    "kcm.workqueueDepth": noWorkQueues,
    "kcm.workqueueLatencyP99": noWorkQueues,
    "kcm.workqueueAddRate": noWorkQueues,
    "resources.apiserverCpuPercent": noLoad,
    "resources.apiserverMemoryPercent": noLoad,
    "resources.etcdCpuPercent": noLoad,
    "resources.etcdMemoryPercent": noLoad,
  },
  permissions: [...genericPermissions, clusterViewerPermission, monitoringViewerPermission],
  docs: [
    {
      title: "Use control plane metrics",
      url: "https://docs.cloud.google.com/kubernetes-engine/docs/how-to/control-plane-metrics",
    },
    {
      title: "Authentication to the API server (gke-gcloud-auth-plugin)",
      url: "https://docs.cloud.google.com/kubernetes-engine/docs/how-to/api-server-authentication",
    },
    { title: "GKE versioning", url: "https://docs.cloud.google.com/kubernetes-engine/versioning" },
  ],
};
