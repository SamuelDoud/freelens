/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** Where the Helm chart of the Freelens server puts the marker that tells clients about it. */
export const freelensServerMarker = { namespace: "kube-public", name: "freelens-server" } as const;

/** The path of the server's own endpoints; every other path is the Kubernetes API. */
export const freelensServerApiPath = "/freelens/v1";

export type FreelensServerFeature = "rows" | "timeline" | "client-certificates";

/** What the marker says about the server. */
export interface FreelensServerMarker {
  readonly url: string;
  readonly version: string;
  readonly features: readonly string[];
  /** The PEM certificates the server's certificate is checked against, when it is not publicly trusted. */
  readonly caBundle?: string;
}

/**
 * How a cluster that has a Freelens server reaches it:
 * - `legacy`: straight to the API server, as without a server;
 * - `server`: through the Freelens server;
 * - `fallback`: straight to the API server because the server failed, until it answers again.
 */
export type FreelensServerMode = "legacy" | "server" | "fallback";

/** The cluster's Freelens server, as the cluster's state carries it to the windows. */
export interface FreelensServerStatus {
  readonly url: string;
  readonly version: string;
  readonly features: readonly string[];
  readonly mode: FreelensServerMode;
  /** Why the cluster is not on the server although its user chose it, or what happened last. */
  readonly message?: string;
}

/** The marker in the data of its ConfigMap, or undefined when it is not one Freelens can use. */
export const parseFreelensServerMarker = (
  data: Record<string, string> | undefined,
): FreelensServerMarker | undefined => {
  const url = data?.url?.trim();

  if (!url) {
    return undefined;
  }

  try {
    if (new URL(url).protocol !== "https:") {
      return undefined;
    }
  } catch {
    return undefined;
  }

  return {
    url: url.replace(/\/+$/, ""),
    version: data?.version?.trim() ?? "",
    features: (data?.features ?? "")
      .split(",")
      .map((feature) => feature.trim())
      .filter(Boolean),
    caBundle: data?.caBundle?.trim() || undefined,
  };
};

export const hasFeature = (
  status: Pick<FreelensServerStatus, "features"> | undefined,
  feature: FreelensServerFeature,
) => status?.features.includes(feature) ?? false;
