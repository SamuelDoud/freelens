/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { parseCalicoSelector } from "./calico-selector";
import { addressMatch, namedPortMatches } from "./compiled";

import type { CalicoSelector } from "./calico-selector";
import type {
  CompiledPolicy,
  CompiledRule,
  Connection,
  Direction,
  EvaluationContext,
  RuleAction,
  RuleMatch,
} from "./compiled";
import type { Endpoint, Labels, PodEndpoint, Protocol, RawPolicy } from "./model";

// Calico's NetworkPolicy and GlobalNetworkPolicy (projectcalico.org/v3, or crd.projectcalico.org/v1)
// in the default tier: selectors, order, the actions Allow, Deny, Pass and Log, protocols, nets and
// ports. Other tiers, host endpoints, HTTP matches and service matches are not evaluated.

interface EntityRule {
  nets?: string[];
  notNets?: string[];
  selector?: string;
  notSelector?: string;
  namespaceSelector?: string;
  ports?: (number | string)[];
  notPorts?: (number | string)[];
  serviceAccounts?: { names?: string[]; selector?: string };
  services?: { name?: string; namespace?: string };
}

interface Rule {
  action?: string;
  protocol?: string | number;
  notProtocol?: string | number;
  ipVersion?: number;
  source?: EntityRule;
  destination?: EntityRule;
  http?: unknown;
  icmp?: unknown;
  notICMP?: unknown;
}

const protocolNumbers: Record<string, Protocol> = { "6": "TCP", "17": "UDP", "132": "SCTP" };

const protocolName = (value: string | number) => {
  const text = String(value).toUpperCase();

  return protocolNumbers[text] ?? text;
};

/** The labels Calico gives a pod's workload endpoint beside its own. */
const endpointLabels = (endpoint: PodEndpoint): Labels => ({
  ...endpoint.labels,
  "projectcalico.org/namespace": endpoint.namespace,
  "projectcalico.org/orchestrator": "k8s",
  ...(endpoint.serviceAccount ? { "projectcalico.org/serviceaccount": endpoint.serviceAccount } : {}),
});

const namespaceLabelsOf = (namespace: string, context: EvaluationContext): Labels | undefined => {
  const labels = context.namespaceLabels(namespace);

  return labels && { ...labels, "projectcalico.org/name": namespace };
};

const parse = (text: string | undefined, what: string, problems: string[]): CalicoSelector | undefined => {
  try {
    return parseCalicoSelector(text);
  } catch (error) {
    problems.push(`${what} "${text}" (${(error as Error).message})`);

    return undefined;
  }
};

const portInList = (ports: readonly (number | string)[], connection: Connection, protocol: Protocol | undefined) => {
  const { port: query, destination } = connection;

  return ports.some((port) => {
    const text = String(port);
    const range = /^(\d+):(\d+)$/.exec(text);

    if (query.port === undefined) return false;
    if (/^\d+$/.test(text)) return query.port === Number(text);
    if (range) return query.port >= Number(range[1]) && query.port <= Number(range[2]);

    return namedPortMatches(destination, text, query, protocol);
  });
};

interface CompiledEntity {
  readonly text: string;
  readonly problems: readonly string[];
  readonly unevaluated: readonly string[];
  /** Whether an endpoint is one of the entity: for the destination entity, on the connection's port. */
  match(
    endpoint: Endpoint,
    connection: Connection,
    protocol: Protocol | undefined,
    context: EvaluationContext,
  ): { matched: boolean; why?: string };
  /** For the destination entity: whether the connection's port is one of its ports. */
  portsMatch(connection: Connection, protocol: Protocol | undefined): { matched: boolean; why?: string };
}

const compileEntity = (
  entity: EntityRule | undefined,
  isDestination: boolean,
  namespace: string | undefined,
): CompiledEntity => {
  const problems: string[] = [];
  const unevaluated: string[] = [];
  const selector = entity?.selector !== undefined ? parse(entity.selector, "the selector", problems) : undefined;
  const notSelector =
    entity?.notSelector !== undefined ? parse(entity.notSelector, "the selector", problems) : undefined;
  const namespaceSelector =
    entity?.namespaceSelector !== undefined
      ? parse(entity.namespaceSelector, "the namespace selector", problems)
      : undefined;

  if (!isDestination && entity?.ports?.length) unevaluated.push("source ports");
  if (!isDestination && entity?.notPorts?.length) unevaluated.push("source ports");
  if (entity?.serviceAccounts?.selector) unevaluated.push("a service account selector");
  if (entity?.services) unevaluated.push("a match on a Service");

  const usesLabels = entity?.selector !== undefined || entity?.namespaceSelector !== undefined;
  const texts = [
    entity?.namespaceSelector !== undefined ? `namespaces matching ${entity.namespaceSelector}` : undefined,
    entity?.selector !== undefined
      ? `endpoints matching ${entity.selector}${entity.namespaceSelector === undefined && namespace ? ` in ${namespace}` : ""}`
      : undefined,
    entity?.notSelector !== undefined ? `not ${entity.notSelector}` : undefined,
    entity?.nets?.length ? entity.nets.join(", ") : undefined,
    entity?.notNets?.length ? `not ${entity.notNets.join(", ")}` : undefined,
    entity?.serviceAccounts?.names?.length ? `service accounts ${entity.serviceAccounts.names.join(", ")}` : undefined,
    isDestination && entity?.ports?.length ? `ports ${entity.ports.join(", ")}` : undefined,
    isDestination && entity?.notPorts?.length ? `not ports ${entity.notPorts.join(", ")}` : undefined,
  ].filter((text) => text !== undefined);

  return {
    text: texts.join(", ") || "anywhere",
    problems,
    unevaluated,
    match: (endpoint, connection, protocol, context) => {
      if (entity?.nets?.length && !entity.nets.some((net) => addressMatch(endpoint, net).matched)) {
        return { matched: false, why: `it is not in ${entity.nets.join(", ")}` };
      }

      if (entity?.notNets?.some((net) => addressMatch(endpoint, net).matched)) {
        return { matched: false, why: `it is in ${entity.notNets.join(", ")}` };
      }

      if (usesLabels || notSelector || entity?.serviceAccounts?.names) {
        if (endpoint.type !== "pod") return { matched: false, why: `${endpoint.cidr} is not a pod` };

        const labels = endpointLabels(endpoint);

        if (namespaceSelector) {
          const namespaceLabels = namespaceLabelsOf(endpoint.namespace, context);

          if (!namespaceLabels)
            return { matched: false, why: `the labels of namespace ${endpoint.namespace} are not known` };
          if (!namespaceSelector(namespaceLabels)) {
            return {
              matched: false,
              why: `namespace ${endpoint.namespace} does not match ${entity?.namespaceSelector}`,
            };
          }
        } else if (selector && namespace !== undefined && endpoint.namespace !== namespace) {
          return {
            matched: false,
            why: `the pod is in ${endpoint.namespace}, the rule selects endpoints in ${namespace}`,
          };
        }

        if (selector && !selector(labels)) return { matched: false, why: `the pod does not match ${entity?.selector}` };
        if (notSelector?.(labels)) return { matched: false, why: `the pod matches ${entity?.notSelector}` };

        if (
          entity?.serviceAccounts?.names?.length &&
          !entity.serviceAccounts.names.includes(endpoint.serviceAccount ?? "")
        ) {
          return { matched: false, why: `the pod does not run as ${entity.serviceAccounts.names.join(" or ")}` };
        }
      }

      return { matched: true };
    },
    portsMatch: (connection, protocol) => {
      if (isDestination && entity?.ports?.length && !portInList(entity.ports, connection, protocol)) {
        return { matched: false, why: `it applies only to ports ${entity.ports.join(", ")}` };
      }

      if (isDestination && entity?.notPorts?.length && portInList(entity.notPorts, connection, protocol)) {
        return { matched: false, why: `it excludes ports ${entity.notPorts.join(", ")}` };
      }

      return { matched: true };
    },
  };
};

const actionOf = (action: string | undefined): RuleAction | undefined =>
  ({ Allow: "allow", Deny: "deny", Pass: "pass", Log: "log" })[action ?? ""] as RuleAction | undefined;

const compileRule = (
  rule: Rule,
  index: number,
  direction: Direction,
  namespace: string | undefined,
  problems: string[],
): CompiledRule => {
  const action = actionOf(rule.action);
  const source = compileEntity(rule.source, false, namespace);
  const destination = compileEntity(rule.destination, true, namespace);
  const protocol = rule.protocol !== undefined ? protocolName(rule.protocol) : undefined;
  const notProtocol = rule.notProtocol !== undefined ? protocolName(rule.notProtocol) : undefined;
  const unevaluated = [...source.unevaluated, ...destination.unevaluated, ...(rule.http ? ["an HTTP match"] : [])];

  problems.push(...source.problems, ...destination.problems);

  return {
    index,
    action: action ?? "deny",
    text: `${rule.action ?? "?"}${protocol ? ` ${protocol}` : ""}${notProtocol ? ` not ${notProtocol}` : ""} from ${source.text} to ${destination.text}`,
    match: (connection, context): RuleMatch => {
      if (!action) return { matched: false, unevaluated: `the action ${rule.action}` };
      if (source.problems.length || destination.problems.length) {
        return { matched: false, unevaluated: "a selector Freelens cannot read" };
      }

      const peerSide = direction === "ingress" ? "source" : "destination";
      const peerResult = (direction === "ingress" ? source : destination).match(
        direction === "ingress" ? connection.source : connection.destination,
        connection,
        protocol as Protocol | undefined,
        context,
      );
      const subjectResult = (direction === "ingress" ? destination : source).match(
        direction === "ingress" ? connection.destination : connection.source,
        connection,
        protocol as Protocol | undefined,
        context,
      );

      if (protocol && protocol !== connection.port.protocol) {
        return { matched: false, miss: peerResult.matched ? "port" : "peer", why: `it applies only to ${protocol}` };
      }

      if (notProtocol && notProtocol === connection.port.protocol) {
        return { matched: false, miss: peerResult.matched ? "port" : "peer", why: `it excludes ${notProtocol}` };
      }

      if (!peerResult.matched) {
        return {
          matched: false,
          miss: "peer",
          why: `the ${peerSide}: ${peerResult.why}`,
          ...(unevaluated.length ? { unevaluated: unevaluated.join(", ") } : {}),
        };
      }

      if (!subjectResult.matched) {
        return {
          matched: false,
          miss: "peer",
          why: `the ${peerSide === "source" ? "destination" : "source"}: ${subjectResult.why}`,
          ...(unevaluated.length ? { unevaluated: unevaluated.join(", ") } : {}),
        };
      }

      const ports = destination.portsMatch(connection, protocol as Protocol | undefined);

      if (!ports.matched) return { matched: false, miss: "port", why: ports.why };

      if (unevaluated.length) return { matched: false, unevaluated: unevaluated.join(", ") };

      return { matched: true };
    },
  };
};

/** Calico's default for `types`: Ingress unless there are only egress rules, Egress when there are egress rules. */
const typesOf = (spec: { types?: string[]; ingress?: unknown[]; egress?: unknown[] }) => {
  if (spec.types?.length) return { ingress: spec.types.includes("Ingress"), egress: spec.types.includes("Egress") };

  const egress = (spec.egress?.length ?? 0) > 0;

  return { ingress: (spec.ingress?.length ?? 0) > 0 || !egress, egress };
};

const compile = (policy: RawPolicy, kind: "CalicoNetworkPolicy" | "CalicoGlobalNetworkPolicy"): CompiledPolicy => {
  const spec = policy.spec ?? {};
  const namespace = kind === "CalicoNetworkPolicy" ? (policy.metadata.namespace ?? "") : undefined;
  const problems: string[] = [];
  const unevaluated: string[] = [];
  const selector = parse(spec.selector, "the selector", problems);
  const namespaceSelector =
    spec.namespaceSelector !== undefined
      ? parse(spec.namespaceSelector, "the namespace selector", problems)
      : undefined;
  const types = typesOf(spec);
  const tier = spec.tier && spec.tier !== "default" ? String(spec.tier) : undefined;
  const rules = (direction: Direction) =>
    types[direction]
      ? ((direction === "ingress" ? spec.ingress : spec.egress) ?? []).map((rule: Rule, index: number) =>
          compileRule(rule ?? {}, index, direction, namespace, problems),
        )
      : [];
  const ingress = rules("ingress");
  const egress = rules("egress");

  if (spec.serviceAccountSelector) unevaluated.push("a service account selector");

  const skipped = tier
    ? `it is in the tier ${tier}; only the default tier is evaluated`
    : spec.doNotTrack || spec.preDNAT || spec.applyOnForward
      ? "it applies to host endpoints"
      : problems.length && !selector
        ? `Freelens cannot read ${problems[0]}`
        : undefined;

  return {
    ref: { kind, name: policy.metadata.name, ...(namespace !== undefined ? { namespace } : {}) },
    tier: "policy",
    order: spec.order === undefined || spec.order === null ? Number.POSITIVE_INFINITY : Number(spec.order),
    ...(namespace !== undefined ? { namespace } : {}),
    selects: (endpoint, evaluationContext) => {
      // One it cannot read may select anything: it is named as not evaluated.
      if (!selector) return true;
      if (spec.serviceAccountSelector) return false;
      if (namespace !== undefined && endpoint.namespace !== namespace) return false;

      if (namespaceSelector) {
        const labels = namespaceLabelsOf(endpoint.namespace, evaluationContext);

        if (!labels || !namespaceSelector(labels)) return false;
      }

      return selector(endpointLabels(endpoint));
    },
    isolates: types,
    affects: types,
    rules: { ingress, egress },
    selectorText: `endpoints matching ${spec.selector || "all()"}${namespace ? ` in ${namespace}` : ""}${spec.namespaceSelector ? ` in namespaces matching ${spec.namespaceSelector}` : ""}`,
    unevaluated: [...unevaluated, ...problems.map((problem) => `Freelens cannot read ${problem}`)],
    ...(skipped ? { skipped } : {}),
  };
};

export const compileCalicoNetworkPolicy = (policy: RawPolicy) => compile(policy, "CalicoNetworkPolicy");

export const compileCalicoGlobalNetworkPolicy = (policy: RawPolicy) => compile(policy, "CalicoGlobalNetworkPolicy");
