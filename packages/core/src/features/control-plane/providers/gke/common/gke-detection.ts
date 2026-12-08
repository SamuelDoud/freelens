/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { commandName, detectionOf, serverHost } from "../../../common/detection";

import type { Detection, DetectionSignals } from "../../../common/provider";

// gcloud names the context gke_<project>_<location>_<cluster>; project ids hold no underscore.
const gkeName = /^gke_([a-z][a-z0-9-]{4,28}[a-z0-9])_([a-z]+-[a-z]+\d(?:-[a-z])?)_(.+)$/;

/** Recognises a GKE cluster: an IP address as the host says nothing alone, so the plugin, a name or the version must. */
export const detectGke = (signals: DetectionSignals): Detection | undefined => {
  const plugin = commandName(signals.exec) === "gke-gcloud-auth-plugin";
  const host = serverHost(signals.server);
  const name = [signals.contextName, signals.clusterName].map((candidate) => gkeName.exec(candidate)).find(Boolean);

  return detectionOf(
    [
      plugin ? { kind: "credential-plugin", detail: "gke-gcloud-auth-plugin" } : undefined,
      host.endsWith(".gke.goog") ? { kind: "api-host", detail: "GKE DNS endpoint" } : undefined,
      name ? { kind: "kubeconfig-names", detail: "gke_<project>_<location>_<cluster>" } : undefined,
      signals.version && /-gke\.\d+/.test(signals.version) ? { kind: "version", detail: signals.version } : undefined,
    ],
    {
      project: name?.[1],
      location: name?.[2],
      region: name?.[2].replace(/-[a-z]$/, ""),
      clusterName: name?.[3],
    },
  );
};
