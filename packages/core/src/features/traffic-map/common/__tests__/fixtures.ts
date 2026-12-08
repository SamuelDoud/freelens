/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type {
  GatewayClassObject,
  GatewayObject,
  IngressObject,
  Listener,
  ReferenceGrantObject,
  RouteKind,
  RouteObject,
  RouteRule,
  ServiceLookup,
  ServiceObject,
  TrafficInputs,
} from "../gateway-api";

export const gatewayClass = (name: string, accepted = true): GatewayClassObject => ({
  metadata: { name },
  spec: { controllerName: "example.com/gateway" },
  status: {
    conditions: [
      { type: "Accepted", status: accepted ? "True" : "False", reason: accepted ? "Accepted" : "InvalidParameters" },
    ],
  },
});

export const listener = (name: string, protocol: string, port: number, extra: Partial<Listener> = {}): Listener => ({
  name,
  protocol,
  port,
  ...extra,
});

export const gateway = (
  namespace: string,
  name: string,
  listeners: Listener[],
  extra: Partial<GatewayObject> = {},
): GatewayObject => ({
  metadata: { namespace, name, creationTimestamp: "2026-01-01T00:00:00Z" },
  spec: { gatewayClassName: "example", listeners },
  ...extra,
});

export const route = (
  kind: RouteKind,
  namespace: string,
  name: string,
  spec: RouteObject["spec"],
  created = "2026-01-01T00:00:00Z",
  status?: RouteObject["status"],
): RouteObject => ({
  kind,
  metadata: { namespace, name, creationTimestamp: created },
  spec,
  ...(status ? { status } : {}),
});

export const httpRoute = (
  namespace: string,
  name: string,
  parent: { namespace?: string; name: string; sectionName?: string },
  rules: RouteRule[],
  options: { hostnames?: string[]; created?: string } = {},
) =>
  route(
    "HTTPRoute",
    namespace,
    name,
    { parentRefs: [parent], ...(options.hostnames ? { hostnames: options.hostnames } : {}), rules },
    options.created,
  );

export const service = (namespace: string, name: string, ports = [80]): ServiceObject => ({
  metadata: { namespace, name },
  spec: { type: "ClusterIP", ports: ports.map((port) => ({ port })) },
});

export const referenceGrant = (
  namespace: string,
  name: string,
  from: { kind: string; namespace: string },
  to: { kind: string; name?: string } = { kind: "Service" },
): ReferenceGrantObject => ({
  metadata: { namespace, name },
  spec: {
    from: [{ group: "gateway.networking.k8s.io", ...from }],
    to: [{ group: "", ...to }],
  },
});

export const ingress = (
  namespace: string,
  name: string,
  spec: IngressObject["spec"],
  extra: Partial<IngressObject> = {},
): IngressObject => ({
  metadata: { namespace, name },
  spec,
  ...extra,
});

export const inputs = (
  parts: Partial<Omit<TrafficInputs, "service">> & { services?: ServiceObject[]; unknownServices?: string[] },
): TrafficInputs => {
  const services = new Map(
    (parts.services ?? []).map((object) => [`${object.metadata.namespace}/${object.metadata.name}`, object]),
  );

  return {
    gatewayClasses: parts.gatewayClasses ?? [gatewayClass("example")],
    gateways: parts.gateways ?? [],
    routes: parts.routes ?? [],
    referenceGrants: parts.referenceGrants ?? [],
    ingresses: parts.ingresses ?? [],
    ingressClasses: parts.ingressClasses ?? [],
    ...(parts.namespaces ? { namespaces: parts.namespaces } : {}),
    ...(parts.endpoints ? { endpoints: parts.endpoints } : {}),
    ...(parts.endpointsRead ? { endpointsRead: parts.endpointsRead } : {}),
    service: (namespace, name): ServiceLookup | undefined => {
      const key = `${namespace}/${name}`;

      if (parts.unknownServices?.includes(key)) return undefined;

      const found = services.get(key);

      return found ? { state: "found", service: found } : { state: "missing" };
    },
  };
};
