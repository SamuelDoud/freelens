/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { LbContext } from "../context";
import type { K8sObject } from "../objects";

export const now = Date.parse("2026-12-10T12:00:00Z");

export const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

export const node = (name: string, options: { ready?: boolean; providerID?: string; ip?: string } = {}): K8sObject => ({
  kind: "Node",
  metadata: { name, uid: `node-${name}` },
  spec: options.providerID ? { providerID: options.providerID } : {},
  status: {
    conditions: [{ type: "Ready", status: options.ready === false ? "False" : "True" }],
    addresses: options.ip ? [{ type: "InternalIP", address: options.ip }] : [],
  },
});

export const service = (
  namespace: string,
  name: string,
  options: {
    ip?: string;
    hostname?: string;
    local?: boolean;
    selector?: Record<string, string>;
    ports?: { port: number; targetPort?: number | string; protocol?: string }[];
    annotations?: Record<string, string>;
    lbClass?: string;
    createdMinutesAgo?: number;
    healthCheckNodePort?: number;
    uid?: string;
    type?: string;
  } = {},
): K8sObject => ({
  kind: "Service",
  apiVersion: "v1",
  metadata: {
    name,
    namespace,
    uid: options.uid ?? `uid-${namespace}-${name}`,
    creationTimestamp: minutesAgo(options.createdMinutesAgo ?? 600),
    annotations: options.annotations ?? {},
    labels: {},
  },
  spec: {
    type: options.type ?? "LoadBalancer",
    selector: options.selector ?? { app: name },
    ports: options.ports ?? [{ port: 80, targetPort: 8080, protocol: "TCP" }],
    externalTrafficPolicy: options.local ? "Local" : "Cluster",
    ...(options.lbClass ? { loadBalancerClass: options.lbClass } : {}),
    ...(options.healthCheckNodePort ? { healthCheckNodePort: options.healthCheckNodePort } : {}),
  },
  status: {
    loadBalancer: {
      ingress: [
        ...(options.ip ? [{ ip: options.ip }] : []),
        ...(options.hostname ? [{ hostname: options.hostname }] : []),
      ],
    },
  },
});

export const pod = (
  namespace: string,
  name: string,
  options: {
    labels?: Record<string, string>;
    node?: string;
    ready?: boolean;
    ip?: string;
    ports?: { name?: string; containerPort: number }[];
    gates?: { type: string; status: string; reason?: string; message?: string }[];
    phase?: string;
  } = {},
): K8sObject => ({
  kind: "Pod",
  metadata: { name, namespace, uid: `pod-${namespace}-${name}`, labels: options.labels ?? {} },
  spec: {
    nodeName: options.node ?? "node-a",
    containers: [{ name: "main", image: "example/app:1", ports: options.ports ?? [] }],
    readinessGates: (options.gates ?? []).map(({ type }) => ({ conditionType: type })),
  },
  status: {
    phase: options.phase ?? "Running",
    podIP: options.ip,
    conditions: [{ type: "Ready", status: options.ready === false ? "False" : "True" }, ...(options.gates ?? [])],
  },
});

export const pool = (name: string, addresses: string[], spec: Record<string, unknown> = {}): K8sObject => ({
  kind: "IPAddressPool",
  apiVersion: "metallb.io/v1beta1",
  metadata: { name, namespace: "metallb-system", uid: `pool-${name}` },
  spec: { addresses, ...spec },
});

/** A ServiceL2Status as MetalLB 0.14.8 was seen to keep it: the label right, `status.node` stale. */
export const l2Status = (namespace: string, service: string, labelNode: string, statusNode: string): K8sObject => ({
  kind: "ServiceL2Status",
  metadata: {
    name: `l2-${service}`,
    namespace: "metallb-system",
    labels: {
      "metallb.io/node": labelNode,
      "metallb.io/service-name": service,
      "metallb.io/service-namespace": namespace,
    },
  },
  status: { node: statusNode, serviceName: service, serviceNamespace: namespace },
});

/** A context whose pods are matched to Services by their selector. */
export const contextOf = (
  options: Partial<LbContext> & { pods?: readonly K8sObject[]; servedKinds?: string[] } = {},
): LbContext => {
  const pods = options.pods;
  const served = new Set(options.servedKinds ?? []);

  return {
    now,
    served: (group, kind) =>
      served.has(`${group}/${kind ?? "*"}`) || (!kind && [...served].some((each) => each.startsWith(`${group}/`))),
    ...options,
    podsOf:
      options.podsOf ??
      (pods
        ? (svc) =>
            pods.filter(
              (each) =>
                each.metadata.namespace === svc.metadata.namespace &&
                Object.entries(svc.spec?.selector ?? {}).every(([key, value]) => each.metadata.labels?.[key] === value),
            )
        : undefined),
  };
};

export const metallbKinds = ["metallb.io/IPAddressPool", "metallb.io/ServiceL2Status"];
