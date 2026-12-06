/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { addressMatch, namedPortMatches, protocolOf, sidesOf } from "./compiled";
import { describeSelector, isEmptySelector, labelsMatch } from "./selectors";

import type { CompiledPolicy, CompiledRule, Connection, Direction, EvaluationContext, RuleMatch } from "./compiled";
import type { Endpoint, RawPolicy } from "./model";
import type { LabelSelector } from "./selectors";

// Kubernetes NetworkPolicy (networking.k8s.io/v1), the whole of it.

interface Peer {
  podSelector?: LabelSelector;
  namespaceSelector?: LabelSelector;
  ipBlock?: { cidr: string; except?: string[] };
}

interface Port {
  protocol?: string;
  port?: number | string;
  endPort?: number;
}

interface Rule {
  from?: Peer[];
  to?: Peer[];
  ports?: Port[];
}

/** The order Calico gives Kubernetes NetworkPolicies among its own, which is where they decide. */
export const kubernetesPolicyOrder = 1000;

/**
 * The directions a policy applies to. The API server fills `policyTypes` in when it stores a policy;
 * this is its rule for one that lacks it: Ingress always, Egress when it has egress rules.
 */
export const policyTypesOf = (spec: { policyTypes?: string[]; egress?: unknown[] } | undefined) => {
  const types = spec?.policyTypes;

  if (types?.length) return { ingress: types.includes("Ingress"), egress: types.includes("Egress") };

  return { ingress: true, egress: (spec?.egress?.length ?? 0) > 0 };
};

export const describeNamespaceSelector = (selector: LabelSelector) =>
  isEmptySelector(selector) ? "every namespace" : `namespaces with ${describeSelector(selector)}`;

const describePeer = (peer: Peer, namespace: string) => {
  if (peer.ipBlock) {
    return `${peer.ipBlock.cidr}${peer.ipBlock.except?.length ? ` except ${peer.ipBlock.except.join(", ")}` : ""}`;
  }

  const pods =
    peer.podSelector && !isEmptySelector(peer.podSelector)
      ? `pods with ${describeSelector(peer.podSelector)}`
      : "every pod";
  const where = peer.namespaceSelector ? describeNamespaceSelector(peer.namespaceSelector) : namespace;

  return `${pods} in ${where}`;
};

/** The ports of a rule in words; given the pod that takes the connection, a named port with the number it has there. */
export const describePorts = (ports: readonly Port[] | undefined, destination?: Endpoint) => {
  if (!ports?.length) return "every port";

  return ports
    .map(({ protocol, port, endPort }) => {
      const name = protocolOf(protocol) ?? String(protocol);

      if (port === undefined) return `every ${name} port`;
      if (endPort !== undefined) return `${name} ${port}-${endPort}`;

      if (typeof port === "string" && destination?.type === "pod" && !/^\d+$/.test(port)) {
        const resolved = destination.ports.find((candidate) => candidate.name === port && candidate.protocol === name);

        return `${name} ${port} (${resolved ? `${resolved.port} on this pod` : "not declared by this pod"})`;
      }

      return `${name} ${port}`;
    })
    .join(", ");
};

const peerMatch = (peer: Peer, other: Endpoint, namespace: string, context: EvaluationContext) => {
  if (peer.ipBlock) {
    const address = addressMatch(other, peer.ipBlock.cidr, peer.ipBlock.except);

    return address.matched && other.type === "pod"
      ? {
          matched: true,
          why: `ipBlock ${peer.ipBlock.cidr} takes the pod's IP; some network plugins, Cilium among them, do not apply ipBlock to traffic between pods`,
        }
      : address;
  }

  if (other.type !== "pod") return { matched: false, why: `${other.cidr} is not a pod` };

  if (peer.namespaceSelector) {
    const labels = context.namespaceLabels(other.namespace);

    if (!labels) return { matched: false, why: `the labels of namespace ${other.namespace} are not known` };

    if (!labelsMatch(peer.namespaceSelector, labels)) {
      return {
        matched: false,
        why: `namespace ${other.namespace} does not have ${describeSelector(peer.namespaceSelector)}`,
      };
    }
  } else if (other.namespace !== namespace) {
    return { matched: false, why: `the pod is in ${other.namespace}, the rule selects pods in ${namespace}` };
  }

  if (peer.podSelector && !labelsMatch(peer.podSelector, other.labels)) {
    return { matched: false, why: `the pod does not have ${describeSelector(peer.podSelector)}` };
  }

  return { matched: true };
};

const kubernetesPortMatches = (ports: readonly Port[] | undefined, connection: Connection) => {
  if (!ports?.length) return true;

  const { port: query, destination } = connection;

  return ports.some(({ protocol, port, endPort }) => {
    const wanted = protocolOf(protocol);

    if (wanted !== query.protocol) return false;
    if (port === undefined) return true;
    if (query.port === undefined) return false;

    if (typeof port === "number" || /^\d+$/.test(port)) {
      const start = Number(port);

      return endPort !== undefined ? query.port >= start && query.port <= endPort : query.port === start;
    }

    return namedPortMatches(destination, port, query, wanted);
  });
};

const compileRule = (rule: Rule, index: number, direction: Direction, namespace: string): CompiledRule => {
  const peers = (direction === "ingress" ? rule.from : rule.to) ?? [];
  const peerText = peers.length ? peers.map((peer) => describePeer(peer, namespace)).join("; or ") : "anywhere";

  return {
    index,
    action: "allow",
    text: `${direction === "ingress" ? "from" : "to"} ${peerText}, on ${describePorts(rule.ports)}`,
    match: (connection, context): RuleMatch => {
      const { peer } = sidesOf(connection, direction);
      let why: string | undefined;
      let peerMatched = peers.length === 0;

      for (const candidate of peers) {
        const result = peerMatch(candidate, peer, namespace, context);

        if (result.matched) {
          peerMatched = true;
          why = result.why;
          break;
        }

        why ??= result.why;
      }

      if (!peerMatched) {
        return {
          matched: false,
          miss: "peer",
          why: peers.length > 1 ? `it is none of its ${peers.length} peers (the first: ${why})` : why,
        };
      }

      if (!kubernetesPortMatches(rule.ports, connection)) {
        return {
          matched: false,
          miss: "port",
          why:
            connection.port.port === undefined
              ? `it allows only ${describePorts(rule.ports)}, and no port was given`
              : `it allows only ${describePorts(rule.ports, connection.destination)}`,
        };
      }

      return { matched: true, why };
    },
  };
};

export const compileNetworkPolicy = (policy: RawPolicy): CompiledPolicy => {
  const namespace = policy.metadata.namespace ?? "";
  const spec = policy.spec ?? {};
  const types = policyTypesOf(spec);
  const podSelector: LabelSelector = spec.podSelector ?? {};
  const rules = (direction: Direction) =>
    types[direction]
      ? ((direction === "ingress" ? spec.ingress : spec.egress) ?? []).map((rule: Rule, index: number) =>
          compileRule(rule ?? {}, index, direction, namespace),
        )
      : [];

  return {
    ref: { kind: "NetworkPolicy", name: policy.metadata.name, namespace },
    tier: "policy",
    order: kubernetesPolicyOrder,
    namespace,
    selects: (endpoint) => endpoint.namespace === namespace && labelsMatch(podSelector, endpoint.labels),
    isolates: types,
    affects: types,
    rules: { ingress: rules("ingress"), egress: rules("egress") },
    selectorText: isEmptySelector(podSelector)
      ? `every pod in ${namespace}`
      : `pods with ${describeSelector(podSelector)} in ${namespace}`,
    unevaluated: [],
  };
};
