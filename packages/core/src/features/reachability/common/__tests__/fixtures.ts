/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { compilePolicies, evaluateConnection } from "../evaluate";

import type { EvaluationContext } from "../compiled";
import type { Endpoint, PodEndpoint, PolicyObjects, PortQuery, RawPolicy } from "../model";

export const namespaces: Record<string, Record<string, string>> = {
  prod: { "kubernetes.io/metadata.name": "prod", team: "a" },
  dev: { "kubernetes.io/metadata.name": "dev", team: "b" },
  "kube-system": { "kubernetes.io/metadata.name": "kube-system" },
};

export const context: EvaluationContext = { namespaceLabels: (name) => namespaces[name] };

export const pod = (
  namespace: string,
  name: string,
  labels: Record<string, string>,
  ip: string,
  ports: PodEndpoint["ports"] = [],
  extra: Partial<PodEndpoint> = {},
): PodEndpoint => ({ type: "pod", namespace, name, labels, ips: [ip], ports, ...extra });

export const web = pod("prod", "web", { app: "web" }, "10.0.1.1", [{ name: "http", port: 8080, protocol: "TCP" }]);
export const db = pod("prod", "db", { app: "db" }, "10.0.1.2", [{ name: "pg", port: 5432, protocol: "TCP" }]);
export const frontend = pod("prod", "frontend", { app: "frontend", role: "fe" }, "10.0.1.3");
export const client = pod("dev", "client", { app: "client" }, "10.0.2.1");
export const devWeb = pod("dev", "web", { app: "web" }, "10.0.2.2");
export const coredns = pod("kube-system", "coredns", { "k8s-app": "kube-dns" }, "10.0.0.10", [
  { name: "dns", port: 53, protocol: "UDP" },
  { name: "dns-tcp", port: 53, protocol: "TCP" },
]);
export const external = (cidr: string): Endpoint => ({ type: "external", cidr });

export const tcp = (port?: number): PortQuery => ({ protocol: "TCP", ...(port !== undefined ? { port } : {}) });
export const udp = (port: number): PortQuery => ({ protocol: "UDP", port });

export const networkPolicy = (namespace: string, name: string, spec: Record<string, unknown>): RawPolicy => ({
  metadata: { name, namespace },
  spec,
});

export const clusterPolicy = (name: string, spec: Record<string, unknown>): RawPolicy => ({ metadata: { name }, spec });

/** Evaluates one connection against the policies. */
export const check = (objects: Partial<PolicyObjects>, source: Endpoint, destination: Endpoint, port: PortQuery) =>
  evaluateConnection(compilePolicies({ networkPolicies: [], ...objects }), { source, destination, port }, context);
