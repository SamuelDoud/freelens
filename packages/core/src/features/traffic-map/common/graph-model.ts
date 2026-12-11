/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { conditionStatus, explainCondition, explainConditions, explainReason, worstStatus } from "./conditions";
import { conditionOf, gatewayApiGroup, namespacedName } from "./gateway-api";
import { displayHostname } from "./hostnames";
import { describeMatch, matchesOf } from "./matching";
import {
  backendsOf,
  indexTopology,
  isAttached,
  listenerConflicts,
  resolveAttachments,
  shadowedRules,
  unpermittedCertificates,
} from "./topology";

import type { GraphStatus, Note } from "./conditions";
import type { IngressBackend, RouteKind, RouteObject, ServiceLookup, TrafficInputs } from "./gateway-api";
import type { Attachment } from "./topology";

export type Lane = "gateway" | "ingress";

export type GraphNodeKind =
  | "GatewayClass"
  | "Gateway"
  | "Listener"
  | RouteKind
  | "Service"
  | "Backend"
  | "IngressClass"
  | "Ingress"
  | "IngressRule"
  | "Endpoint"
  | "More";

/** The column of a kind in the layout, left to right in the direction of the traffic. */
export const nodeRank: Record<GraphNodeKind, number> = {
  GatewayClass: 0,
  IngressClass: 0,
  Gateway: 1,
  Ingress: 1,
  Listener: 2,
  IngressRule: 2,
  HTTPRoute: 3,
  GRPCRoute: 3,
  TLSRoute: 3,
  TCPRoute: 3,
  UDPRoute: 3,
  Service: 4,
  Backend: 4,
  Endpoint: 5,
  More: 5,
};

/** The object behind a node, for its details panel. */
export interface GraphObjectRef {
  readonly apiGroup: string;
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
}

export interface GraphNode {
  readonly id: string;
  readonly kind: GraphNodeKind;
  readonly lane: Lane;
  readonly name: string;
  readonly namespace?: string;
  /** A short second line: a listener's protocol, port and hostname, a Gateway's address. */
  readonly detail?: string;
  readonly status: GraphStatus;
  readonly notes: readonly Note[];
  /** Missing objects, such as a Service a route names that does not exist, have none. */
  readonly object?: GraphObjectRef;
  /** More about it, for the side panel: a route's rules, a listener's TLS certificates. */
  readonly lines?: readonly string[];
  /** For a Service: "namespace/name", to expand it to its endpoints. */
  readonly serviceKey?: string;
  /** A marker on the node: the health of its load balancer. */
  readonly badge?: NodeBadge;
}

export interface NodeBadge {
  readonly text: string;
  readonly status: GraphStatus;
}

export interface GraphEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly status: GraphStatus;
  /** Set on an edge the controller or the rules refuse: it carries no traffic. */
  readonly refused?: boolean;
  readonly label?: string;
  readonly notes: readonly Note[];
}

export interface TrafficGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

/** The most endpoints shown for one Service; the rest are counted on one node. */
export const maxEndpointsPerService = 20;

interface MutableNode {
  id: string;
  kind: GraphNodeKind;
  lane: Lane;
  name: string;
  namespace?: string;
  detail?: string;
  status?: GraphStatus;
  notes: Note[];
  object?: GraphObjectRef;
  lines: string[];
  serviceKey?: string;
  badge?: NodeBadge;
}

interface MutableEdge {
  id: string;
  from: string;
  to: string;
  statuses: GraphStatus[];
  refused?: boolean;
  label?: string;
  notes: Note[];
}

class GraphBuilder {
  readonly nodes = new Map<string, MutableNode>();
  readonly edges = new Map<string, MutableEdge>();

  node(id: string, init: Omit<MutableNode, "id" | "notes" | "lines">): MutableNode {
    let node = this.nodes.get(id);

    if (!node) {
      node = { id, notes: [], lines: [], ...init };
      this.nodes.set(id, node);
    }

    return node;
  }

  edge(
    from: string,
    to: string,
    status: GraphStatus,
    init: { label?: string; refused?: boolean; notes?: Note[] } = {},
  ) {
    const id = `${from}->${to}`;
    let edge = this.edges.get(id);

    if (!edge) {
      edge = { id, from, to, statuses: [], notes: [] };
      this.edges.set(id, edge);
    }

    edge.statuses.push(status);
    edge.notes.push(...(init.notes ?? []));
    edge.refused = edge.refused === undefined ? init.refused : edge.refused && init.refused;
    edge.label ??= init.label;

    return edge;
  }

  build(): TrafficGraph {
    return {
      nodes: [...this.nodes.values()].map(({ lines, notes, status, ...node }) => ({
        ...node,
        status: status ?? worstStatus(notes.map((note) => note.status)),
        notes,
        ...(lines.length ? { lines } : {}),
      })),
      edges: [...this.edges.values()].map(({ statuses, notes, refused, label, ...edge }) => ({
        ...edge,
        status: worstStatus([...statuses, ...notes.map((note) => note.status)]),
        notes,
        ...(refused ? { refused } : {}),
        ...(label ? { label } : {}),
      })),
    };
  }
}

const routeId = (route: RouteObject) =>
  `route:${route.kind}:${namespacedName(route.metadata.namespace, route.metadata.name)}`;
const gatewayId = (key: string) => `gateway:${key}`;
const listenerId = (gatewayKey: string, listener: string) => `listener:${gatewayKey}/${listener}`;
const serviceId = (lane: Lane, namespace: string, name: string) => `svc:${lane}:${namespace}/${name}`;

const describeLookup = (lookup: ServiceLookup | undefined, key: string): Note => {
  if (!lookup) return { status: "unknown", text: `Reading Service ${key}…` };

  switch (lookup.state) {
    case "found": {
      const ports = (lookup.service.spec?.ports ?? []).map((port) =>
        port.name ? `${port.port} (${port.name})` : `${port.port}`,
      );

      return {
        status: "ok",
        text: `${lookup.service.spec?.type ?? "ClusterIP"} Service, ports ${ports.join(", ") || "none"}.`,
      };
    }
    case "missing":
      return {
        status: "error",
        text: `There is no Service ${key}: traffic sent to it fails.`,
      };
    default:
      return { status: "unknown", text: lookup.reason };
  }
};

const addEndpoints = (graph: GraphBuilder, inputs: TrafficInputs, lane: Lane, key: string, parentId: string) => {
  const { endpointsRead } = inputs;
  const endpoints =
    inputs.endpoints?.get(key) ??
    (endpointsRead?.namespaces.has(key.split("/")[0])
      ? { endpoints: [], onlyNotReady: endpointsRead.onlyNotReady }
      : undefined);

  if (!endpoints) return;

  const service = graph.nodes.get(parentId);

  if (endpoints.error) {
    service?.notes.push({ status: "unknown", text: `Its endpoints could not be read: ${endpoints.error}` });

    return;
  }

  const ready = endpoints.endpoints.filter((endpoint) => endpoint.ready).length;

  service?.notes.push(
    endpoints.endpoints.length === 0
      ? { status: "error", text: "It has no endpoints: no Pod serves its traffic." }
      : {
          status: ready === 0 ? "error" : ready < endpoints.endpoints.length ? "warning" : "ok",
          text: `${ready} of ${endpoints.endpoints.length} endpoints are ready.`,
        },
  );

  const shown = endpoints.onlyNotReady
    ? endpoints.endpoints.filter((endpoint) => !endpoint.ready)
    : endpoints.endpoints;

  for (const endpoint of shown.slice(0, maxEndpointsPerService)) {
    const id = `ep:${lane}:${key}/${endpoint.name}`;
    const status: GraphStatus = endpoint.ready ? "ok" : endpoint.terminating ? "warning" : "error";

    graph
      .node(id, {
        kind: "Endpoint",
        lane,
        name: endpoint.pod ?? endpoint.name,
        namespace: key.split("/")[0],
        detail: [endpoint.pod ? endpoint.name : undefined, endpoint.node].filter(Boolean).join(" on ") || undefined,
        status,
        ...(endpoint.pod
          ? { object: { apiGroup: "", kind: "Pod", namespace: key.split("/")[0], name: endpoint.pod } }
          : {}),
      })
      .notes.push({
        status,
        text: endpoint.ready
          ? "Ready: it gets traffic."
          : endpoint.terminating
            ? "Terminating."
            : "Not ready: it gets no traffic.",
      });
    graph.edge(parentId, id, status);
  }

  const rest = shown.length - maxEndpointsPerService;

  if (rest > 0) {
    const id = `more:${lane}:${key}`;

    graph.node(id, { kind: "More", lane, name: `${rest} more`, status: "ok" });
    graph.edge(parentId, id, "ok");
  }
};

/** Marks the node of a load balancer with its verdict: a badge, and a note for the side panel. */
const markLoadBalancer = (
  node: MutableNode,
  inputs: TrafficInputs,
  kind: "Service" | "Gateway" | "Ingress",
  namespace: string,
  name: string,
) => {
  const verdict = inputs.loadBalancer?.(kind, namespace, name);

  if (!verdict) return;

  node.badge = { text: "LB", status: verdict.status };
  node.notes.push({ status: verdict.status, text: `Load balancer: ${verdict.text}. Its details say why.` });
};

const addService = (graph: GraphBuilder, inputs: TrafficInputs, lane: Lane, namespace: string, name: string) => {
  const id = serviceId(lane, namespace, name);
  const key = `${namespace}/${name}`;

  if (!graph.nodes.has(id)) {
    const lookup = inputs.service(namespace, name);
    const note = describeLookup(lookup, key);
    const node = graph.node(id, {
      kind: "Service",
      lane,
      name,
      namespace,
      detail:
        lookup?.state === "found"
          ? (lookup.service.spec?.type ?? "ClusterIP")
          : lookup?.state === "missing"
            ? "not found"
            : undefined,
      serviceKey: key,
      ...(lookup?.state === "missing" ? {} : { object: { apiGroup: "", kind: "Service", namespace, name } }),
    });

    node.notes.push(note);

    if (lookup?.state === "found" && lookup.service.spec?.type === "LoadBalancer") {
      markLoadBalancer(node, inputs, "Service", namespace, name);
    }

    addEndpoints(graph, inputs, lane, key, id);
  }

  return id;
};

/** A note when a Service lacks the port a backend names. */
const portNote = (
  lookup: ServiceLookup | undefined,
  key: string,
  port: number | string | undefined,
): Note | undefined => {
  if (lookup?.state !== "found" || port === undefined) return undefined;

  const ports = lookup.service.spec?.ports ?? [];

  if (lookup.service.spec?.type === "ExternalName") return undefined;

  return ports.some((servicePort) => (typeof port === "number" ? servicePort.port === port : servicePort.name === port))
    ? undefined
    : { status: "warning", text: `Service ${key} has no port ${port}.` };
};

const addGatewayLane = (graph: GraphBuilder, inputs: TrafficInputs) => {
  const index = indexTopology(inputs);
  const classNames = new Set(inputs.gatewayClasses.map((gatewayClass) => gatewayClass.metadata.name));

  for (const gatewayClass of inputs.gatewayClasses) {
    const node = graph.node(`class:${gatewayClass.metadata.name}`, {
      kind: "GatewayClass",
      lane: "gateway",
      name: gatewayClass.metadata.name,
      detail: gatewayClass.spec?.controllerName,
      object: { apiGroup: gatewayApiGroup, kind: "GatewayClass", name: gatewayClass.metadata.name },
    });
    const accepted = conditionOf(gatewayClass.status?.conditions, "Accepted");

    node.notes.push(
      accepted
        ? explainCondition(accepted, gatewayClass.metadata)
        : {
            status: "unknown",
            text: `No controller has reported on this class. Is ${gatewayClass.spec?.controllerName ?? "its controller"} running?`,
          },
    );
  }

  for (const gateway of inputs.gateways) {
    const key = namespacedName(gateway.metadata.namespace, gateway.metadata.name);
    const className = gateway.spec?.gatewayClassName ?? "";
    const addresses = (gateway.status?.addresses ?? []).map(({ value }) => value).filter(Boolean);
    const id = gatewayId(key);
    const node = graph.node(id, {
      kind: "Gateway",
      lane: "gateway",
      name: gateway.metadata.name,
      namespace: gateway.metadata.namespace,
      detail: addresses.join(", ") || "no address",
      object: {
        apiGroup: gatewayApiGroup,
        kind: "Gateway",
        namespace: gateway.metadata.namespace,
        name: gateway.metadata.name,
      },
    });
    const conditions = explainConditions(gateway.status?.conditions, gateway.metadata, ["Accepted", "Programmed"]);

    node.notes.push(
      ...(conditions.length
        ? conditions
        : [
            {
              status: "unknown" as const,
              text: `No controller has reported on this Gateway. Does one run for class ${className}?`,
            },
          ]),
    );

    markLoadBalancer(node, inputs, "Gateway", gateway.metadata.namespace ?? "", gateway.metadata.name);

    if (!classNames.has(className)) {
      graph
        .node(`class:${className}`, {
          kind: "GatewayClass",
          lane: "gateway",
          name: className,
          detail: "not found",
          status: "error",
        })
        .notes.push({
          status: "error",
          text: `There is no GatewayClass ${className}: no controller serves the Gateways of this class.`,
        });
    }

    graph.edge(`class:${className}`, id, "ok");

    const conflicts = listenerConflicts(gateway);

    for (const listener of gateway.spec?.listeners ?? []) {
      const listenerStatus = gateway.status?.listeners?.find(({ name }) => name === listener.name);
      const lid = listenerId(key, listener.name);
      const listenerNode = graph.node(lid, {
        kind: "Listener",
        lane: "gateway",
        name: listener.name,
        namespace: gateway.metadata.namespace,
        detail: `${listener.protocol} :${listener.port} ${displayHostname(listener.hostname)}`,
      });
      const reported = explainConditions(listenerStatus?.conditions, gateway.metadata);
      const conflict = conflicts.get(listener.name);

      listenerNode.notes.push(...reported);

      if (conflict && !conditionOf(listenerStatus?.conditions, "Conflicted")) {
        listenerNode.notes.push({
          status: "error",
          text: `${conflict.reason}: ${conflict.message} ${explainReason(conflict.reason)}`,
        });
      }

      const certificates = unpermittedCertificates(gateway, listener, index.referenceGrants);

      if (certificates.length && !conditionOf(listenerStatus?.conditions, "ResolvedRefs")) {
        listenerNode.notes.push({
          status: "error",
          text: `RefNotPermitted: no ReferenceGrant lets the Gateway use the certificate ${certificates.join(", ")}.`,
        });
      }

      if (listener.tls) {
        listenerNode.lines.push(
          `TLS ${listener.tls.mode ?? "Terminate"}${listener.tls.certificateRefs?.length ? `, certificates ${listener.tls.certificateRefs.map((ref) => namespacedName(ref.namespace, ref.name)).join(", ")}` : ""}`,
        );
      }

      listenerNode.lines.push(
        `Routes from ${listener.allowedRoutes?.namespaces?.from ?? "Same"} namespace${listener.allowedRoutes?.namespaces?.from === "All" ? "s" : ""}`,
      );

      if (listenerStatus?.attachedRoutes !== undefined) {
        listenerNode.lines.push(`${listenerStatus.attachedRoutes} attached routes, as the controller counts them`);
      }

      graph.edge(id, lid, "ok");
    }
  }

  const attachments = resolveAttachments(inputs, index);
  const attachmentsByRoute = new Map<RouteObject, Attachment[]>();

  for (const attachment of attachments) {
    attachmentsByRoute.set(attachment.route, [...(attachmentsByRoute.get(attachment.route) ?? []), attachment]);
  }

  for (const route of inputs.routes) {
    const id = routeId(route);
    const node = graph.node(id, {
      kind: route.kind,
      lane: "gateway",
      name: route.metadata.name,
      namespace: route.metadata.namespace,
      detail: route.spec?.hostnames?.length ? route.spec.hostnames.join(", ") : undefined,
      object: {
        apiGroup: gatewayApiGroup,
        kind: route.kind,
        namespace: route.metadata.namespace,
        name: route.metadata.name,
      },
    });
    const routeAttachments = attachmentsByRoute.get(route) ?? [];

    if (!route.spec?.parentRefs?.length) {
      node.notes.push({ status: "warning", text: "It names no parent, so no Gateway serves it." });
    }

    for (const attachment of routeAttachments) {
      addAttachment(graph, attachment, id);
    }

    const attached = routeAttachments.filter((attachment) => attachment.listener && isAttached(attachment));
    const refused = routeAttachments.filter(
      (attachment) => !isAttached(attachment) && attachment.reason !== "OtherParent",
    );

    if (refused.length) {
      node.notes.push({
        status: attached.length ? "warning" : "error",
        text: attached.length
          ? `Attached to ${attached.length} listener${attached.length === 1 ? "" : "s"}, refused by ${refused.length}.`
          : "No listener takes it: it serves no traffic.",
      });
    }

    for (const attachment of routeAttachments) {
      if (attachment.resolvedRefs) {
        node.notes.push(explainCondition(attachment.resolvedRefs, route.metadata));
      }
    }

    addRouteRules(graph, inputs, route, id, index.referenceGrants);
  }

  const shadowed = new Map<string, Note>();

  for (const rule of shadowedRules(attachments)) {
    const key = `${routeId(rule.route)}#${rule.ruleIndex}`;

    if (!shadowed.has(key)) {
      shadowed.set(key, {
        status: "warning",
        text: `Rule ${rule.ruleIndex + 1} gets no requests for ${displayHostname(rule.hostname)}: rule ${rule.byRuleIndex + 1} of ${rule.by.kind} ${namespacedName(rule.by.metadata.namespace, rule.by.metadata.name)} selects the same requests and takes precedence, being older or, at the same age, first by name.`,
      });
      graph.nodes.get(routeId(rule.route))?.notes.push(shadowed.get(key) as Note);
    }
  }
};

const addAttachment = (graph: GraphBuilder, attachment: Attachment, routeNodeId: string) => {
  const { route, gatewayKey, gateway, listener, reported, reason, message } = attachment;
  const node = graph.nodes.get(routeNodeId);

  if (reason === "OtherParent") {
    node?.notes.push({ status: "unknown", text: message ?? "" });

    return;
  }

  const notes: Note[] = [];

  if (reported) notes.push(explainCondition(reported, route.metadata));

  if (!attachment.attaches && reason) {
    notes.push({
      status: reported?.status === "True" ? "ok" : "error",
      text: `${reported?.status === "True" ? "The rules of the specification would refuse it, but the controller accepts it. " : ""}${reason}: ${message ?? ""} ${explainReason(reason) ?? ""}`.trim(),
    });
  } else if (reason === "Unknown") {
    notes.push({ status: "unknown", text: message ?? "" });
  }

  const attached = isAttached(attachment);
  const status: GraphStatus = reported
    ? conditionStatus(reported)
    : attached
      ? reason === "Unknown"
        ? "unknown"
        : "ok"
      : "error";
  const label = attachment.hostnames.filter(Boolean).join(", ") || undefined;

  if (!gateway) {
    const id = gatewayId(gatewayKey);

    graph
      .node(id, {
        kind: "Gateway",
        lane: "gateway",
        name: attachment.parentRef.name,
        namespace: gatewayKey.includes("/") ? gatewayKey.split("/")[0] : undefined,
        detail: "not found",
        status: "error",
      })
      .notes.push({ status: "error", text: `There is no Gateway ${gatewayKey}.` });
    graph.edge(id, routeNodeId, "error", { refused: true, notes });

    return;
  }

  graph.edge(listener ? listenerId(gatewayKey, listener.name) : gatewayId(gatewayKey), routeNodeId, status, {
    refused: !attached,
    notes,
    label,
  });
};

const addRouteRules = (
  graph: GraphBuilder,
  inputs: TrafficInputs,
  route: RouteObject,
  routeNodeId: string,
  grants: TrafficInputs["referenceGrants"],
) => {
  const node = graph.nodes.get(routeNodeId);
  const backends = backendsOf(route, grants);
  const rules = route.spec?.rules ?? [];

  rules.forEach((rule, ruleIndex) => {
    const matches = matchesOf(rule)
      .map((match) => describeMatch(route.kind, match))
      .join(" or ");
    const targets = (rule.backendRefs ?? [])
      .map(
        (ref) =>
          `${namespacedName(ref.namespace, ref.name)}${ref.port ? `:${ref.port}` : ""}${(rule.backendRefs?.length ?? 0) > 1 ? ` (weight ${ref.weight ?? 1})` : ""}`,
      )
      .join(", ");

    node?.lines.push(
      `Rule ${ruleIndex + 1}${rule.name ? ` "${rule.name}"` : ""}: ${matches} → ${targets || "no backend"}`,
    );

    if (!rule.backendRefs?.length && !rule.filters?.length) {
      node?.notes.push({
        status: "warning",
        text: `Rule ${ruleIndex + 1} has no backend${route.kind === "HTTPRoute" || route.kind === "GRPCRoute" ? ": its requests get an error (HTTP 500)" : ""}.`,
      });
    }
  });

  for (const backend of backends) {
    const rule = rules[backend.ruleIndex];
    const notes: Note[] = [];
    let targetId: string;
    let status: GraphStatus = "ok";

    if (backend.kind === "Service" && backend.group === "") {
      targetId = addService(graph, inputs, "gateway", backend.namespace, backend.ref.name);

      const lookup = inputs.service(backend.namespace, backend.ref.name);
      const missingPort = portNote(lookup, `${backend.namespace}/${backend.ref.name}`, backend.ref.port);

      if (lookup?.state === "missing") {
        status = "error";
        notes.push({
          status: "error",
          text: `BackendNotFound: there is no Service ${backend.namespace}/${backend.ref.name}.`,
        });
      }

      if (missingPort) notes.push(missingPort);
    } else {
      targetId = `backend:gateway:${backend.group}/${backend.kind}:${backend.namespace}/${backend.ref.name}`;
      graph
        .node(targetId, {
          kind: "Backend",
          lane: "gateway",
          name: backend.ref.name,
          namespace: backend.namespace,
          detail: backend.kind,
          status: "unknown",
          object: { apiGroup: backend.group, kind: backend.kind, namespace: backend.namespace, name: backend.ref.name },
        })
        .notes.push({
          status: "unknown",
          text: `A backend of kind ${backend.kind}${backend.group ? ` (${backend.group})` : ""}, which the traffic map does not read.`,
        });
    }

    if (backend.grant) {
      notes.push({
        status: "ok",
        text: `Crosses namespaces, allowed by ReferenceGrant ${namespacedName(backend.grant.metadata.namespace, backend.grant.metadata.name)}.`,
      });
    }

    if (backend.notPermitted) {
      status = "error";
      notes.push({ status: "error", text: `RefNotPermitted: ${backend.notPermitted}` });
    }

    if (backend.ref.weight === 0) {
      notes.push({
        status: "ok",
        text: `Weight 0 in rule ${backend.ruleIndex + 1}: it gets no traffic from that rule.`,
      });
    }

    const matches = rule
      ? matchesOf(rule)
          .map((match) => describeMatch(route.kind, match))
          .join(" or ")
      : "";

    notes.push({
      status: "ok",
      text: `Rule ${backend.ruleIndex + 1}: ${matches}${(rule?.backendRefs?.length ?? 0) > 1 ? `, weight ${backend.ref.weight ?? 1}` : ""}.`,
    });

    if (status !== "ok") {
      node?.notes.push({
        status: "warning",
        text: `A backend of rule ${backend.ruleIndex + 1} cannot be used: ${notes
          .filter((note) => note.status === "error")
          .map((note) => note.text)
          .join(" ")}`,
      });
    }

    graph.edge(routeNodeId, targetId, status, {
      notes,
      label: matches.length <= 40 ? matches : `${matches.slice(0, 39)}…`,
      refused: status === "error",
    });
  }
};

const defaultIngressClassAnnotation = "ingressclass.kubernetes.io/is-default-class";

const ingressBackendTarget = (
  graph: GraphBuilder,
  inputs: TrafficInputs,
  namespace: string,
  backend: IngressBackend,
) => {
  if (backend.service) {
    const id = addService(graph, inputs, "ingress", namespace, backend.service.name);
    const lookup = inputs.service(namespace, backend.service.name);
    const port = backend.service.port?.number ?? backend.service.port?.name;
    const notes = [portNote(lookup, `${namespace}/${backend.service.name}`, port)].filter((note): note is Note =>
      Boolean(note),
    );

    if (lookup?.state === "missing")
      notes.push({ status: "error", text: `There is no Service ${namespace}/${backend.service.name}.` });

    return { id, notes, port };
  }

  if (backend.resource) {
    const id = `backend:ingress:${backend.resource.apiGroup ?? ""}/${backend.resource.kind}:${namespace}/${backend.resource.name}`;

    graph.node(id, {
      kind: "Backend",
      lane: "ingress",
      name: backend.resource.name,
      namespace,
      detail: backend.resource.kind,
      status: "unknown",
      object: {
        apiGroup: backend.resource.apiGroup ?? "",
        kind: backend.resource.kind,
        namespace,
        name: backend.resource.name,
      },
    });

    return { id, notes: [], port: undefined };
  }

  return undefined;
};

const addIngressLane = (graph: GraphBuilder, inputs: TrafficInputs) => {
  const classes = new Map(inputs.ingressClasses.map((ingressClass) => [ingressClass.metadata.name, ingressClass]));
  const defaultClass = inputs.ingressClasses.find(
    (ingressClass) => ingressClass.metadata.annotations?.[defaultIngressClassAnnotation] === "true",
  );

  for (const ingressClass of inputs.ingressClasses) {
    graph.node(`iclass:${ingressClass.metadata.name}`, {
      kind: "IngressClass",
      lane: "ingress",
      name: ingressClass.metadata.name,
      detail: ingressClass.spec?.controller,
      status: "ok",
      object: { apiGroup: "networking.k8s.io", kind: "IngressClass", name: ingressClass.metadata.name },
    });
  }

  for (const ingress of inputs.ingresses) {
    const namespace = ingress.metadata.namespace ?? "";
    const key = `${namespace}/${ingress.metadata.name}`;
    const id = `ingress:${key}`;
    const addresses = (ingress.status?.loadBalancer?.ingress ?? [])
      .map(({ ip, hostname }) => ip ?? hostname)
      .filter(Boolean);
    const node = graph.node(id, {
      kind: "Ingress",
      lane: "ingress",
      name: ingress.metadata.name,
      namespace,
      detail: addresses.join(", ") || "no address",
      object: { apiGroup: "networking.k8s.io", kind: "Ingress", namespace, name: ingress.metadata.name },
    });
    const className =
      ingress.spec?.ingressClassName ??
      ingress.metadata.annotations?.["kubernetes.io/ingress.class"] ??
      defaultClass?.metadata.name;

    node.notes.push(
      addresses.length
        ? { status: "ok", text: `Address ${addresses.join(", ")}.` }
        : {
            status: "unknown",
            text: "No address reported yet: the controller has not handled it, or does not report addresses.",
          },
    );
    markLoadBalancer(node, inputs, "Ingress", namespace, ingress.metadata.name);

    if (!className) {
      node.notes.push({
        status: "warning",
        text: "It names no IngressClass and there is no default class: which controller serves it is up to the controllers.",
      });
    } else {
      if (!classes.has(className)) {
        graph
          .node(`iclass:${className}`, {
            kind: "IngressClass",
            lane: "ingress",
            name: className,
            detail: "no IngressClass object",
            status: "warning",
          })
          .notes.push({
            status: "warning",
            text: `There is no IngressClass ${className}; a controller may still take the class by its name.`,
          });
      }

      graph.edge(`iclass:${className}`, id, "ok");
    }

    for (const tls of ingress.spec?.tls ?? []) {
      node.lines.push(
        `TLS for ${tls.hosts?.join(", ") || "every host"}${tls.secretName ? ` with Secret ${tls.secretName}` : ""}`,
      );
    }

    if (ingress.spec?.defaultBackend) {
      const target = ingressBackendTarget(graph, inputs, namespace, ingress.spec.defaultBackend);

      if (target) {
        graph.edge(id, target.id, worstStatus(target.notes.map((note) => note.status)), {
          label: "default",
          notes: [{ status: "ok", text: "The default backend: requests no rule takes." }, ...target.notes],
        });
      }
    }

    (ingress.spec?.rules ?? []).forEach((rule, ruleIndex) => {
      (rule.http?.paths ?? []).forEach((path, pathIndex) => {
        const ruleId = `irule:${key}/${ruleIndex}/${pathIndex}`;
        const target = ingressBackendTarget(graph, inputs, namespace, path.backend);
        const status = worstStatus((target?.notes ?? []).map((note) => note.status));

        graph
          .node(ruleId, {
            kind: "IngressRule",
            lane: "ingress",
            name: `${rule.host || "*"}${path.path ?? "/"}`,
            namespace,
            detail: path.pathType,
            status: status === "error" ? "error" : status === "warning" ? "warning" : "ok",
          })
          .notes.push(...(target?.notes ?? []));
        graph.edge(id, ruleId, "ok");

        if (target) {
          graph.edge(ruleId, target.id, status, {
            notes: target.notes,
            label: target.port !== undefined ? `:${target.port}` : undefined,
          });
        }
      });
    });
  }
};

/** The traffic map of a cluster: the Gateway API lane and the Ingress lane, unfiltered and uncapped. */
export const buildTrafficGraph = (inputs: TrafficInputs): TrafficGraph => {
  const graph = new GraphBuilder();

  addGatewayLane(graph, inputs);
  addIngressLane(graph, inputs);

  return graph.build();
};
