/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * An API server endpoint reduced to what identifies it: the lowercased host and the port. A cloud
 * returns the endpoint with or without a scheme (EKS `https://ABC.gr7.us-west-2.eks.amazonaws.com`,
 * GKE `34.1.2.3`), a kubeconfig with a scheme and sometimes the default port.
 */
export const normalizeEndpoint = (endpoint: string): string | undefined => {
  const trimmed = endpoint.trim();

  if (!trimmed) {
    return undefined;
  }

  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const port = url.port || (url.protocol === "http:" ? "80" : "443");

    return host ? `${host}:${port}` : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether the cluster the cloud describes is the kubeconfig's: one of the cloud's endpoints (a
 * cluster may have a public, a private and a DNS endpoint) is the kubeconfig's server.
 */
export const matchesKubeconfigServer = (cloudEndpoints: readonly (string | undefined)[], server: string): boolean => {
  const wanted = normalizeEndpoint(server);

  return (
    wanted !== undefined &&
    cloudEndpoints.some((endpoint) => endpoint !== undefined && normalizeEndpoint(endpoint) === wanted)
  );
};
