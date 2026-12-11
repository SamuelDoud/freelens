/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { conditionStatus, explainCondition } from "../../traffic-map/common/conditions";
import {
  gatewayCloudRefs,
  gceBackends,
  ingressBackendServices,
  ingressCloudRefs,
  serviceCloudRefs,
} from "./cloud-refs";
import { cloudRows } from "./cloud-rows";
import { endpointsFromPods } from "./endpoints";
import { allocatedPool, l2Announcer } from "./metallb";
import { ageMs, formatDuration, isLoadBalancerService, keyOf, plural, statusAddresses, worstOf } from "./objects";
import { pendingReason } from "./pending";

import type { Condition } from "../../traffic-map/common/gateway-api";
import type { CloudLbRef, CloudLbState } from "./cloud";
import type { CloudSummary, LbIssue } from "./cloud-rows";
import type { LbContext } from "./context";
import type { LbEndpoint } from "./endpoints";
import type { K8sObject, LbLine, LbObjectKind, LbRow, LbStatus, LbVerdict } from "./objects";

/** A load balancer without an address this long is pending, not still being set up. */
export const pendingAfterMs = 5 * 60_000;
/** A condition reported false this long is a problem, not a controller still at work. */
export const conditionGraceMs = 2 * 60_000;

export interface LbEvent {
  readonly type: string;
  readonly reason: string;
  readonly message: string;
  readonly ageMs: number;
  readonly count?: number;
}

/** What is read for one object beyond the cluster's lists: its endpoints and events, and the cloud. */
export interface ObjectFacts {
  readonly endpoints?: readonly LbEndpoint[];
  /**
   * The names of the ports a Service's EndpointSlices carry: a port whose named target no pod
   * declares is in none of them.
   */
  readonly slicePorts?: readonly string[];
  readonly events?: readonly LbEvent[];
  readonly cloud?: CloudLbState;
}

export interface RelatedVerdict {
  readonly role: string;
  readonly kind: "Service";
  readonly namespace: string;
  readonly name: string;
  readonly verdict: LbVerdict;
}

export interface LbReport {
  readonly kind: LbObjectKind;
  readonly namespace: string;
  readonly name: string;
  readonly uid?: string;
  readonly verdict: LbVerdict;
  readonly rows: readonly LbRow[];
  /** The free signals say something may be wrong: the checks' sweep reads its cloud side. */
  readonly suspicious: boolean;
  readonly refs: readonly CloudLbRef[];
  readonly addresses: readonly string[];
  readonly pending?: { readonly ageMs: number; readonly reason?: string };
  /** Traffic to the address reaches a node that drops it. */
  readonly blackHole?: string;
  readonly related: readonly RelatedVerdict[];
  readonly cloud?: CloudSummary;
  readonly endpoints?: { readonly ready: number; readonly total: number };
}

const verdictOf = (issues: readonly LbIssue[], healthyText: string): LbVerdict => {
  const status = worstOf(issues.map((issue) => issue.status));
  const top = issues.filter((issue) => issue.status === status).sort((left, right) => left.rank - right.rank)[0];

  return top ? { status, text: top.text } : { status: "ok", text: healthyText };
};

const eventRows = (events: readonly LbEvent[] | undefined): LbRow[] => {
  if (!events?.length) return [];

  const sorted = [...events].sort(
    (left, right) => Number(right.type === "Warning") - Number(left.type === "Warning") || left.ageMs - right.ageMs,
  );

  return [
    {
      label: "Events",
      text: plural(events.length, "event") + " in the last hour",
      lines: sorted.slice(0, 5).map((event) => ({
        status: event.type === "Warning" ? ("warning" as const) : undefined,
        text: `${event.reason}: ${event.message} (${formatDuration(event.ageMs)} ago${event.count && event.count > 1 ? `, ${event.count} times` : ""})`,
      })),
    },
  ];
};

const portDeclared = (pods: readonly K8sObject[], name: string) =>
  pods.some((pod) =>
    ((pod.spec?.containers ?? []) as { ports?: { name?: string }[] }[]).some((container) =>
      (container.ports ?? []).some((port) => port.name === name),
    ),
  );

/**
 * The named target ports of a Service that no pod it selects declares: those pods get no traffic on
 * them. Told by the pods when they are known, else by the ports the EndpointSlices carry.
 */
export const missingPortNames = (
  service: K8sObject,
  pods: readonly K8sObject[] | undefined,
  slicePorts?: readonly string[],
): string[] => {
  const ports = ((service.spec?.ports ?? []) as { name?: string; targetPort?: number | string }[]).filter(
    (port): port is { name?: string; targetPort: string } =>
      typeof port.targetPort === "string" && !/^\d+$/.test(port.targetPort),
  );
  const missing = pods?.length
    ? ports.filter(({ targetPort }) => !portDeclared(pods, targetPort))
    : slicePorts?.length
      ? ports.filter(({ name }) => !slicePorts.includes(name ?? ""))
      : [];

  return [...new Set(missing.map(({ targetPort }) => targetPort))];
};

const describePorts = (service: K8sObject) =>
  ((service.spec?.ports ?? []) as { port: number; targetPort?: number | string; protocol?: string }[])
    .map(
      ({ port, targetPort, protocol }) =>
        `${port} → ${targetPort ?? port}${protocol && protocol !== "TCP" ? `/${protocol}` : ""}`,
    )
    .join(", ");

const isNodeReady = (node: K8sObject | undefined) =>
  ((node?.status?.conditions ?? []) as { type: string; status: string }[]).some(
    ({ type, status }) => type === "Ready" && status === "True",
  );

/** The endpoints of a Service, with the readiness gates of its pods when they are known. */
const endpointsOf = (service: K8sObject, context: LbContext, facts: ObjectFacts) => {
  const pods = context.podsOf?.(service);

  if (!facts.endpoints) return pods ? endpointsFromPods(pods) : undefined;

  if (!pods) return facts.endpoints;

  const gates = new Map(endpointsFromPods(pods).map((endpoint) => [endpoint.pod, endpoint.failingGates]));

  return facts.endpoints.map((endpoint) => {
    const failing = endpoint.pod ? gates.get(endpoint.pod) : undefined;

    return failing ? { ...endpoint, failingGates: failing } : endpoint;
  });
};

const implementationText = (service: K8sObject, context: LbContext, announcer: string | undefined) => {
  const pool = allocatedPool(service);
  const vipHost = service.metadata.annotations?.["kube-vip.io/vipHost"];

  if (pool) return `MetalLB, pool ${pool}${announcer ? `, announced by node ${announcer}` : ""}`;
  if (vipHost) return `kube-vip, on node ${vipHost}`;
  if (service.spec?.loadBalancerClass) return `class ${service.spec.loadBalancerClass}`;
  if (context.cloud === "aws") return "AWS";
  if (context.cloud === "gcp") return "Google Cloud";

  // Which of the cluster's implementations gave this address is not known: naming one would be a guess.
  return "";
};

/** The health of a LoadBalancer Service's load balancer, from its objects, and the cloud when given. */
export const analyzeService = (service: K8sObject, context: LbContext, facts: ObjectFacts = {}): LbReport => {
  const addresses = statusAddresses(service.status?.loadBalancer?.ingress);
  const rows: LbRow[] = [];
  const issues: LbIssue[] = [];
  const local = service.spec?.externalTrafficPolicy === "Local";
  const announcer =
    (context.l2Statuses && l2Announcer(service, context.l2Statuses, context.nodes)) ??
    service.metadata.annotations?.["kube-vip.io/vipHost"];
  const endpoints = endpointsOf(service, context, facts);
  const pods = context.podsOf?.(service);
  const hasSelector = Object.keys(service.spec?.selector ?? {}).length > 0;
  let suspicious = false;
  let pending: LbReport["pending"];
  let blackHole: string | undefined;

  if (addresses.length) {
    const how = implementationText(service, context, announcer);

    rows.push({ label: "Address", status: "ok", text: `${addresses.join(", ")}${how ? ` · ${how}` : ""}` });
  } else {
    const age = ageMs(service.metadata.creationTimestamp, context.now);
    const reason = pendingReason(service, context);
    const long = age >= pendingAfterMs;

    pending = { ageMs: age, ...(reason ? { reason } : {}) };
    suspicious = true;
    rows.push({
      label: "Address",
      status: long ? "warning" : "unknown",
      text: long ? `None after ${formatDuration(age)}` : "Waiting for one",
    });
    rows.push({
      label: "Why",
      status: reason ? "warning" : "unknown",
      text: reason ?? "Nothing in the cluster's objects says why; the controller's events below may.",
    });
    issues.push(
      long
        ? { status: "warning", text: `Pending ${formatDuration(age)}`, rank: 0 }
        : { status: "unknown", text: "Waiting for an address", rank: 0 },
    );
  }

  const readyNodes = new Set(
    (endpoints ?? []).filter((each) => each.ready && each.node).map((each) => each.node as string),
  );

  if (local) {
    const nodeCount = context.nodes?.length;
    const lines: LbLine[] = [];
    let status: LbStatus = readyNodes.size ? "ok" : "error";

    if (announcer && endpoints && addresses.length && !readyNodes.has(announcer)) {
      blackHole = `Traffic to ${addresses[0]} arrives at node ${announcer}, which announces it and has no ready endpoint of the Service: the Local policy drops it there.`;
      status = "error";
      lines.push({ status: "error", text: blackHole });
    }

    rows.push({
      label: "Traffic policy",
      status,
      text: `Local: ready endpoints on ${plural(readyNodes.size, "node")}${nodeCount ? ` of ${nodeCount}` : ""}${service.spec?.healthCheckNodePort ? `; the others answer 503 on the health-check port ${service.spec.healthCheckNodePort} and get no traffic` : ""}`,
      lines,
    });

    if (endpoints && (!readyNodes.size || blackHole)) suspicious = true;
  }

  if (announcer && addresses.length && !blackHole) {
    const node = context.nodes?.find((each) => each.metadata.name === announcer);

    if (node && !isNodeReady(node)) {
      blackHole = `Node ${announcer}, which announces ${addresses[0]}, is not Ready: traffic to the address may be lost until another node takes it over.`;
      rows.push({ label: "Announcer", status: "error", text: blackHole });
    }
  }

  if (blackHole) issues.push({ status: "error", text: `Traffic dropped at node ${announcer}`, rank: 3 });

  if (endpoints && hasSelector) {
    const ready = endpoints.filter((each) => each.ready).length;
    const terminating = endpoints.filter((each) => each.terminating).length;
    const notReady = endpoints.length - ready - terminating;
    const parts = [
      `${ready} ready`,
      ...(notReady > 0 ? [`${notReady} not ready`] : []),
      ...(terminating ? [`${terminating} terminating`] : []),
    ];

    rows.push({
      label: "Endpoints",
      status: ready === 0 ? "error" : ready < endpoints.length ? "warning" : "ok",
      text:
        ready === 0
          ? `None ready${endpoints.length ? ` (${parts.join(", ")})` : ""}: the load balancer has nothing to send traffic to`
          : parts.join(", "),
    });

    if (ready === 0 && addresses.length) issues.push({ status: "error", text: "No ready endpoints", rank: 2 });
    else if (ready < endpoints.length)
      issues.push({ status: "warning", text: `Degraded: ${ready} of ${endpoints.length} endpoints ready`, rank: 5 });

    if (ready < endpoints.length || ready === 0) suspicious = true;

    const gated = endpoints.filter((each) => each.failingGates?.length);

    if (gated.length) {
      rows.push({
        label: "Health check",
        status: gated.length === endpoints.length ? "error" : "warning",
        text: `${gated.length} of ${plural(endpoints.length, "pod")} fail the load balancer's health check`,
        lines: gated.slice(0, 5).map((each) => ({
          status: "warning" as const,
          text: `pod ${each.pod}: ${[each.failingGates?.[0]?.reason, each.failingGates?.[0]?.message].filter(Boolean).join(": ") || "not healthy yet"}`,
        })),
      });
      issues.push({ status: "warning", text: `${gated.length} pods fail the load balancer's health check`, rank: 4 });
      suspicious = true;
    }
  }

  const missing = missingPortNames(service, pods, facts.slicePorts);

  rows.push({
    label: "Ports",
    status: missing.length ? "warning" : undefined,
    text: describePorts(service),
    lines: missing.map((name) => ({
      status: "warning" as const,
      text: `No pod the Service selects declares a container port named ${name}: those pods get no traffic on it.`,
    })),
  });

  if (missing.length) issues.push({ status: "warning", text: `No pod declares port ${missing[0]}`, rank: 6 });

  const cloud = cloudRows(facts.cloud, {
    endpoints,
    nodes: context.nodes,
    ...(local ? { localReadyNodes: readyNodes } : {}),
    servicePorts: ((service.spec?.ports ?? []) as { port: number }[]).map(({ port }) => port),
  });

  rows.push(...cloud.rows, ...eventRows(facts.events));
  issues.push(...cloud.issues);

  return {
    kind: "Service",
    namespace: service.metadata.namespace ?? "",
    name: service.metadata.name,
    ...(service.metadata.uid ? { uid: service.metadata.uid } : {}),
    verdict: verdictOf(
      issues,
      cloud.summary ? `Healthy: ${plural(cloud.summary.healthy, "target")} healthy` : "Healthy",
    ),
    rows,
    suspicious,
    refs: serviceCloudRefs(service, context),
    addresses,
    ...(pending ? { pending } : {}),
    ...(blackHole ? { blackHole } : {}),
    related: [],
    ...(cloud.summary ? { cloud: cloud.summary } : {}),
    ...(endpoints && hasSelector
      ? { endpoints: { ready: endpoints.filter((each) => each.ready).length, total: endpoints.length } }
      : {}),
  };
};

const servicesIndex = new WeakMap<readonly K8sObject[], Map<string, K8sObject>>();

const serviceByKey = (context: LbContext) => {
  const services = context.services;

  if (!services) return undefined;

  let index = servicesIndex.get(services);

  if (!index) {
    index = new Map(services.map((service) => [keyOf(service), service]));
    servicesIndex.set(services, index);
  }

  return index;
};

/** The LoadBalancer Services that hold one of these addresses: the controller's own, for an Ingress or a Gateway. */
const servicesWithAddress = (addresses: readonly string[], context: LbContext) =>
  addresses.length
    ? (context.services ?? []).filter(
        (service) =>
          isLoadBalancerService(service) &&
          statusAddresses(service.status?.loadBalancer?.ingress).some((address) => addresses.includes(address)),
      )
    : [];

const relatedOf = (
  service: K8sObject,
  role: string,
  context: LbContext,
): { related: RelatedVerdict; report: LbReport } => {
  const report = analyzeService(service, context);

  return {
    report,
    related: {
      role,
      kind: "Service",
      namespace: service.metadata.namespace ?? "",
      name: service.metadata.name,
      verdict: report.verdict,
    },
  };
};

const relatedIssue = (related: RelatedVerdict, report: LbReport): LbIssue | undefined =>
  related.verdict.status === "ok" || related.verdict.status === "unknown"
    ? undefined
    : {
        status: report.verdict.status,
        text: `${related.role} ${related.namespace}/${related.name}: ${related.verdict.text}`,
        rank: 1,
      };

const controllerOfIngress = (ingress: K8sObject, context: LbContext) => {
  const className =
    (ingress.spec?.ingressClassName as string | undefined) ??
    ingress.metadata.annotations?.["kubernetes.io/ingress.class"];
  const ingressClass = className ? context.ingressClasses?.find((each) => each.metadata.name === className) : undefined;

  return { className, controller: ingressClass?.spec?.controller as string | undefined };
};

/** The health of the load balancer in front of an Ingress: its controller's Service, its backends, the cloud. */
export const analyzeIngress = (ingress: K8sObject, context: LbContext, facts: ObjectFacts = {}): LbReport => {
  const addresses = statusAddresses(ingress.status?.loadBalancer?.ingress);
  const rows: LbRow[] = [];
  const issues: LbIssue[] = [];
  const related: RelatedVerdict[] = [];
  const { className, controller } = controllerOfIngress(ingress, context);
  let suspicious = false;

  if (addresses.length) {
    rows.push({ label: "Address", status: "ok", text: addresses.join(", ") });
  } else {
    const age = ageMs(ingress.metadata.creationTimestamp, context.now);

    rows.push({
      label: "Address",
      status: "unknown",
      text: age >= pendingAfterMs ? "None: no controller has published one" : "Waiting for one",
    });
    issues.push({ status: "unknown", text: "No address yet", rank: 3 });
  }

  if (className || controller) {
    rows.push({
      label: "Controller",
      text: [className && `class ${className}`, controller].filter(Boolean).join(" · "),
    });
  }

  for (const service of servicesWithAddress(addresses, context).slice(0, 3)) {
    const { related: verdict, report } = relatedOf(service, "Controller Service", context);
    const issue = relatedIssue(verdict, report);

    related.push(verdict);

    if (issue) issues.push(issue);
    if (report.suspicious) suspicious = true;
  }

  const services = serviceByKey(context);
  const backendLines: LbLine[] = [];

  for (const backend of ingressBackendServices(ingress)) {
    const key = `${ingress.metadata.namespace}/${backend.name}`;
    const service = context.lookupService
      ? context.lookupService(ingress.metadata.namespace ?? "", backend.name)
      : services
        ? (services.get(key) ?? null)
        : undefined;

    if (service === null) {
      backendLines.push({ status: "error", text: `${backend.name}: the Service does not exist` });
      continue;
    }

    if (!service) continue;

    const ports = (service.spec?.ports ?? []) as { port: number; name?: string }[];

    if (backend.port !== undefined && !ports.some((port) => port.port === backend.port || port.name === backend.port)) {
      backendLines.push({ status: "error", text: `${backend.name}: the Service has no port ${backend.port}` });
      continue;
    }

    const pods = context.podsOf?.(service);

    if (pods) {
      const endpoints = endpointsFromPods(pods);
      const ready = endpoints.filter((each) => each.ready).length;

      if (ready < endpoints.length || !ready) suspicious = true;

      backendLines.push({
        status: ready === 0 ? "error" : ready < endpoints.length ? "warning" : "ok",
        text: `${backend.name}:${backend.port ?? ""} ${ready} of ${plural(endpoints.length, "pod")} ready`,
      });
    }
  }

  const uniqueLines = backendLines.filter(
    (line, index) => backendLines.findIndex((each) => each.text === line.text) === index,
  );

  if (uniqueLines.length) {
    const status = worstOf(uniqueLines.map((line) => line.status));

    rows.push({ label: "Backends", status, text: plural(uniqueLines.length, "backend"), lines: uniqueLines });

    if (status === "error") issues.push({ status: "error", text: "A backend cannot take traffic", rank: 2 });
  }

  const gce = gceBackends(ingress);

  if (gce) {
    const entries = Object.entries(gce);
    const unhealthy = entries.filter(([, health]) => health !== "HEALTHY");

    rows.push({
      label: "GCE backends",
      status: !unhealthy.length ? "ok" : unhealthy.length === entries.length ? "error" : "warning",
      text: `${entries.length - unhealthy.length} of ${plural(entries.length, "backend")} HEALTHY`,
      lines: unhealthy.map(([name, health]) => ({ status: "error" as const, text: `${name}: ${health}` })),
    });

    if (unhealthy.length) {
      issues.push({
        status: unhealthy.length === entries.length ? "error" : "warning",
        text: `${unhealthy.length} of ${plural(entries.length, "backend")} unhealthy`,
        rank: 0,
      });
    }
  }

  const cloud = cloudRows(facts.cloud, { nodes: context.nodes });

  rows.push(...cloud.rows, ...eventRows(facts.events));
  issues.push(...cloud.issues);

  return {
    kind: "Ingress",
    namespace: ingress.metadata.namespace ?? "",
    name: ingress.metadata.name,
    ...(ingress.metadata.uid ? { uid: ingress.metadata.uid } : {}),
    verdict: verdictOf(issues, "Healthy"),
    rows,
    suspicious,
    refs: ingressCloudRefs(ingress, context),
    addresses,
    related,
    ...(cloud.summary ? { cloud: cloud.summary } : {}),
  };
};

const gatewayServiceLabels = (gateway: K8sObject) => (service: K8sObject) => {
  const labels = service.metadata.labels ?? {};
  const { name, namespace } = gateway.metadata;

  return (
    (labels["gateway.networking.k8s.io/gateway-name"] === name && service.metadata.namespace === namespace) ||
    (labels["gateway.envoyproxy.io/owning-gateway-name"] === name &&
      labels["gateway.envoyproxy.io/owning-gateway-namespace"] === namespace) ||
    (labels["io.cilium.gateway/owning-gateway"] === name && service.metadata.namespace === namespace)
  );
};

/** The Services that carry a Gateway's traffic in the cluster: by the labels controllers give them, else by address. */
export const gatewayServices = (gateway: K8sObject, context: LbContext): K8sObject[] => {
  const labelled = [
    ...new Map(
      (context.services ?? []).filter(gatewayServiceLabels(gateway)).map((service) => [keyOf(service), service]),
    ).values(),
  ];

  return labelled.length
    ? labelled
    : servicesWithAddress(
        ((gateway.status?.addresses ?? []) as { value?: string }[]).map(({ value }) => value ?? ""),
        context,
      );
};

const isCurrent = (condition: Condition, object: K8sObject) =>
  condition.observedGeneration === undefined ||
  object.metadata.generation === undefined ||
  condition.observedGeneration >= object.metadata.generation;

/** A condition that is a problem: reported for the current generation, bad, and for longer than the grace. */
export const failingCondition = (
  conditions: readonly Condition[] | undefined,
  type: string,
  object: K8sObject,
  now: number,
): (Condition & { lastTransitionTime?: string }) | undefined => {
  const condition = (conditions ?? []).find((each) => each.type === type) as
    | (Condition & { lastTransitionTime?: string })
    | undefined;

  if (!condition || !isCurrent(condition, object)) return undefined;

  const status = conditionStatus(condition);

  return (status === "error" || status === "warning") && ageMs(condition.lastTransitionTime, now) >= conditionGraceMs
    ? condition
    : undefined;
};

/** The routes attached to a Gateway that one of its parents refuses, or whose references do not resolve. */
export const routeProblems = (gateway: K8sObject, routes: readonly K8sObject[], now: number) =>
  routes.flatMap((route) =>
    ((route.status?.parents ?? []) as { parentRef?: { name?: string; namespace?: string }; conditions?: Condition[] }[])
      .filter(
        ({ parentRef }) =>
          parentRef?.name === gateway.metadata.name &&
          (parentRef.namespace ?? route.metadata.namespace) === gateway.metadata.namespace,
      )
      .flatMap(({ conditions }) =>
        ["Accepted", "ResolvedRefs"]
          .map((type) => failingCondition(conditions, type, route, now))
          .filter((condition): condition is Condition => Boolean(condition))
          .map((condition) => ({ route, condition })),
      ),
  );

/** The health of a Gateway: its conditions and listeners, the Service that carries its traffic, the cloud. */
export const analyzeGateway = (gateway: K8sObject, context: LbContext, facts: ObjectFacts = {}): LbReport => {
  const addresses = ((gateway.status?.addresses ?? []) as { value?: string }[])
    .map(({ value }) => value ?? "")
    .filter(Boolean);
  const rows: LbRow[] = [];
  const issues: LbIssue[] = [];
  const related: RelatedVerdict[] = [];
  const conditions = gateway.status?.conditions as Condition[] | undefined;
  let suspicious = false;

  const statusLines = ["Accepted", "Programmed"].flatMap((type) => {
    const condition = conditions?.find((each) => each.type === type);

    return condition ? [explainCondition(condition, gateway.metadata)] : [];
  });

  rows.push({
    label: "Status",
    status: statusLines.length ? worstOf(statusLines.map((line) => line.status)) : "unknown",
    text: statusLines.length
      ? statusLines.map((line) => line.text.split(".")[0]).join(", ")
      : "No controller has reported on it",
    lines: statusLines.filter((line) => line.status !== "ok"),
  });

  for (const type of ["Accepted", "Programmed"]) {
    const failing = failingCondition(conditions, type, gateway, context.now);

    if (failing) {
      issues.push({
        status: "error",
        text: `Not ${type.toLowerCase()}${failing.reason ? `: ${failing.reason}` : ""}`,
        rank: 0,
      });
      suspicious = true;
    }
  }

  const listenerLines = (
    (gateway.status?.listeners ?? []) as { name: string; attachedRoutes?: number; conditions?: Condition[] }[]
  ).flatMap((listener) =>
    (listener.conditions ?? [])
      .filter((condition) => conditionStatus(condition) !== "ok" && isCurrent(condition, gateway))
      .map((condition) => ({
        ...explainCondition(condition, gateway.metadata),
        text: `${listener.name}: ${explainCondition(condition, gateway.metadata).text}`,
      })),
  );
  const listenerCount = (gateway.spec?.listeners ?? []).length;

  rows.push({
    label: "Listeners",
    status: listenerLines.length ? worstOf(listenerLines.map((line) => line.status)) : "ok",
    text: `${plural(listenerCount, "listener")}${listenerLines.length ? `, ${listenerLines.length} with problems` : ""}`,
    lines: listenerLines,
  });

  if (listenerLines.some((line) => line.status === "error")) {
    issues.push({ status: "warning", text: "A listener has problems", rank: 2 });
  }

  rows.push({
    label: "Address",
    status: addresses.length ? "ok" : "unknown",
    text: addresses.length ? addresses.join(", ") : "None yet",
  });

  for (const service of gatewayServices(gateway, context).slice(0, 3)) {
    const { related: verdict, report } = relatedOf(service, "Data-plane Service", context);
    const issue = relatedIssue(verdict, report);

    related.push(verdict);

    if (issue) issues.push(issue);
    if (report.suspicious) suspicious = true;
  }

  if (context.routes) {
    const problems = routeProblems(gateway, context.routes, context.now);

    if (problems.length) {
      rows.push({
        label: "Routes",
        status: "warning",
        text: `${plural(problems.length, "route problem")}`,
        lines: problems.slice(0, 10).map(({ route, condition }) => ({
          status: "warning" as const,
          text: `${route.kind ?? "Route"} ${keyOf(route)}: ${explainCondition(condition, route.metadata).text}`,
        })),
      });
      issues.push({ status: "warning", text: `${plural(problems.length, "route problem")}`, rank: 4 });
    }
  }

  const cloud = cloudRows(facts.cloud, { nodes: context.nodes });

  rows.push(...cloud.rows, ...eventRows(facts.events));
  issues.push(...cloud.issues);

  return {
    kind: "Gateway",
    namespace: gateway.metadata.namespace ?? "",
    name: gateway.metadata.name,
    ...(gateway.metadata.uid ? { uid: gateway.metadata.uid } : {}),
    verdict: verdictOf(issues, "Healthy"),
    rows,
    suspicious,
    refs: gatewayCloudRefs(gateway, context),
    addresses,
    related,
    ...(cloud.summary ? { cloud: cloud.summary } : {}),
  };
};

export const analyze = (kind: LbObjectKind, object: K8sObject, context: LbContext, facts?: ObjectFacts) =>
  kind === "Service"
    ? analyzeService(object, context, facts)
    : kind === "Ingress"
      ? analyzeIngress(object, context, facts)
      : analyzeGateway(object, context, facts);
