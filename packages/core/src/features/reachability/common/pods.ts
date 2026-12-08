/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { protocolOf } from "./compiled";

import type { ContainerPort, PodEndpoint } from "./model";

/** What the evaluator needs of a Pod object as the API returns it. */
export interface PodObject {
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
    readonly labels?: Record<string, string>;
    readonly ownerReferences?: { kind: string; name: string }[];
  };
  readonly spec?: {
    readonly hostNetwork?: boolean;
    readonly serviceAccountName?: string;
    readonly containers?: { ports?: { name?: string; containerPort: number; protocol?: string }[] }[];
    readonly initContainers?: { ports?: { name?: string; containerPort: number; protocol?: string }[] }[];
  };
  readonly status?: { readonly podIP?: string; readonly podIPs?: { ip: string }[] };
}

export const podEndpointOf = (pod: PodObject): PodEndpoint => {
  const ports: ContainerPort[] = [];

  // Sidecars are init containers that keep running, and their ports take connections too.
  for (const container of [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? [])]) {
    for (const port of container.ports ?? []) {
      const protocol = protocolOf(port.protocol);

      if (protocol && Number.isInteger(port.containerPort)) {
        ports.push({ ...(port.name ? { name: port.name } : {}), port: port.containerPort, protocol });
      }
    }
  }

  const ips = pod.status?.podIPs?.map(({ ip }) => ip) ?? (pod.status?.podIP ? [pod.status.podIP] : []);

  return {
    type: "pod",
    namespace: pod.metadata.namespace ?? "",
    name: pod.metadata.name,
    labels: { ...(pod.metadata.labels ?? {}) },
    ips,
    ports,
    ...(pod.spec?.serviceAccountName ? { serviceAccount: pod.spec.serviceAccountName } : {}),
    ...(pod.spec?.hostNetwork ? { hostNetwork: true } : {}),
  };
};
