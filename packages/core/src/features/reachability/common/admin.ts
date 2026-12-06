/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { addressMatch, namedPortMatches, protocolOf, sidesOf } from "./compiled";
import { describeNamespaceSelector } from "./kubernetes";
import { describeSelector, isEmptySelector, labelsMatch } from "./selectors";

import type {
  CompiledPolicy,
  CompiledRule,
  Connection,
  Direction,
  EvaluationContext,
  RuleAction,
  RuleMatch,
} from "./compiled";
import type { Endpoint, PodEndpoint, RawPolicy } from "./model";
import type { LabelSelector } from "./selectors";

// AdminNetworkPolicy and BaselineAdminNetworkPolicy (policy.networking.k8s.io/v1alpha1): cluster
// policies that decide before the NetworkPolicies of the namespaces, and after them.

interface PodsSelector {
  namespaceSelector?: LabelSelector;
  podSelector?: LabelSelector;
}

interface Subject {
  namespaces?: LabelSelector;
  pods?: PodsSelector;
}

interface Peer extends Subject {
  networks?: string[];
  nodes?: LabelSelector;
  domainNames?: string[];
}

interface Port {
  portNumber?: { protocol?: string; port: number };
  namedPort?: string;
  portRange?: { protocol?: string; start: number; end: number };
}

interface Rule {
  name?: string;
  action?: string;
  from?: Peer[];
  to?: Peer[];
  ports?: Port[];
}

const subjectMatch = (subject: Subject, endpoint: PodEndpoint, context: EvaluationContext) => {
  const labels = context.namespaceLabels(endpoint.namespace);

  if (subject.namespaces) return labels !== undefined && labelsMatch(subject.namespaces, labels);

  if (subject.pods) {
    return (
      labels !== undefined &&
      labelsMatch(subject.pods.namespaceSelector ?? {}, labels) &&
      labelsMatch(subject.pods.podSelector ?? {}, endpoint.labels)
    );
  }

  return false;
};

const describeSubject = (subject: Subject) => {
  if (subject.namespaces) return `every pod in ${describeNamespaceSelector(subject.namespaces)}`;

  if (subject.pods) {
    const pods = isEmptySelector(subject.pods.podSelector)
      ? "every pod"
      : `pods with ${describeSelector(subject.pods.podSelector)}`;

    return `${pods} in ${describeNamespaceSelector(subject.pods.namespaceSelector ?? {})}`;
  }

  return "no pods";
};

const describePeer = (peer: Peer) => {
  if (peer.networks) return peer.networks.join(", ");
  if (peer.nodes) return `nodes with ${describeSelector(peer.nodes) || "any labels"}`;
  if (peer.domainNames) return peer.domainNames.join(", ");

  return describeSubject(peer);
};

const describePorts = (ports: readonly Port[] | undefined) =>
  ports?.length
    ? ports
        .map((port) => {
          if (port.portNumber) return `${protocolOf(port.portNumber.protocol)} ${port.portNumber.port}`;
          if (port.portRange)
            return `${protocolOf(port.portRange.protocol)} ${port.portRange.start}-${port.portRange.end}`;

          return `port ${port.namedPort}`;
        })
        .join(", ")
    : "every port";

const peerMatch = (
  peer: Peer,
  other: Endpoint,
  context: EvaluationContext,
): { matched: boolean; why?: string; unevaluated?: string } => {
  if (peer.networks) {
    let why: string | undefined;

    for (const network of peer.networks) {
      const result = addressMatch(other, network);

      if (result.matched) return result;
      why ??= result.why;
    }

    return { matched: false, why };
  }

  if (peer.nodes) return { matched: false, unevaluated: "a peer of nodes" };
  if (peer.domainNames) return { matched: false, unevaluated: "a peer of domain names" };

  if (other.type !== "pod") return { matched: false, why: `${other.cidr} is not a pod` };

  return subjectMatch(peer, other, context)
    ? { matched: true }
    : { matched: false, why: `the pod is not one of ${describePeer(peer)}` };
};

const portMatches = (ports: readonly Port[] | undefined, connection: Connection) => {
  if (!ports?.length) return true;

  const { port: query, destination } = connection;

  return ports.some((port) => {
    if (port.portNumber)
      return protocolOf(port.portNumber.protocol) === query.protocol && port.portNumber.port === query.port;

    if (port.portRange) {
      return (
        protocolOf(port.portRange.protocol) === query.protocol &&
        query.port !== undefined &&
        query.port >= port.portRange.start &&
        query.port <= port.portRange.end
      );
    }

    return port.namedPort !== undefined && namedPortMatches(destination, port.namedPort, query);
  });
};

const actionOf = (action: string | undefined): RuleAction | undefined =>
  action === "Allow" ? "allow" : action === "Deny" ? "deny" : action === "Pass" ? "pass" : undefined;

const compileRule = (rule: Rule, index: number, direction: Direction): CompiledRule => {
  const peers = (direction === "ingress" ? rule.from : rule.to) ?? [];
  const action = actionOf(rule.action);

  return {
    index,
    ...(rule.name ? { name: rule.name } : {}),
    action: action ?? "deny",
    text: `${rule.action ?? "?"} ${direction === "ingress" ? "from" : "to"} ${peers.map(describePeer).join("; or ") || "nothing"}, on ${describePorts(rule.ports)}`,
    match: (connection, context): RuleMatch => {
      if (!action) return { matched: false, unevaluated: `the action ${rule.action}` };

      const { peer } = sidesOf(connection, direction);
      let why: string | undefined;
      let unevaluated: string | undefined;

      for (const candidate of peers) {
        const result = peerMatch(candidate, peer, context);

        if (result.matched) {
          if (!portMatches(rule.ports, connection)) {
            return { matched: false, miss: "port", why: `it applies only to ${describePorts(rule.ports)}` };
          }

          return { matched: true, why: result.why };
        }

        why ??= result.why;
        unevaluated ??= result.unevaluated;
      }

      return { matched: false, miss: "peer", why, ...(unevaluated ? { unevaluated } : {}) };
    },
  };
};

const compile = (policy: RawPolicy, kind: "AdminNetworkPolicy" | "BaselineAdminNetworkPolicy"): CompiledPolicy => {
  const spec = policy.spec ?? {};
  const subject: Subject = spec.subject ?? {};
  const ingress = ((spec.ingress ?? []) as Rule[]).map((rule, index) => compileRule(rule, index, "ingress"));
  const egress = ((spec.egress ?? []) as Rule[]).map((rule, index) => compileRule(rule, index, "egress"));

  return {
    ref: { kind, name: policy.metadata.name },
    tier: kind === "AdminNetworkPolicy" ? "admin" : "baseline",
    order: kind === "AdminNetworkPolicy" ? Number(spec.priority ?? 0) : 0,
    selects: (endpoint, context) => subjectMatch(subject, endpoint, context),
    isolates: { ingress: false, egress: false },
    affects: { ingress: ingress.length > 0, egress: egress.length > 0 },
    rules: { ingress, egress },
    selectorText: describeSubject(subject),
    unevaluated: [],
  };
};

export const compileAdminNetworkPolicy = (policy: RawPolicy) => compile(policy, "AdminNetworkPolicy");

export const compileBaselineAdminNetworkPolicy = (policy: RawPolicy) => compile(policy, "BaselineAdminNetworkPolicy");
