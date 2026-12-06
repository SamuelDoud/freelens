/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { addressMatch, namedPortMatches, sidesOf } from "./compiled";
import { kubernetesPolicyOrder } from "./kubernetes";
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
import type { Endpoint, Labels, PodEndpoint, RawPolicy } from "./model";
import type { LabelSelector } from "./selectors";

// CiliumNetworkPolicy and CiliumClusterwideNetworkPolicy (cilium.io/v2), at layers 3 and 4:
// endpoint selectors, entities, CIDR rules and ports. Layer 7 rules, FQDN rules, toServices,
// groups and nodes are named as not evaluated, never guessed.

const namespaceLabel = "io.kubernetes.pod.namespace";
const namespaceLabelsPrefix = "io.cilium.k8s.namespace.labels.";
const serviceAccountLabel = "io.cilium.k8s.policy.serviceaccount";

interface CidrRule {
  cidr?: string;
  except?: string[];
  cidrGroupRef?: string;
}

interface PortRule {
  ports?: { port?: string | number; endPort?: number; protocol?: string }[];
  rules?: Record<string, unknown>;
  serverNames?: string[];
}

type Rule = Record<string, any>;

const unevaluatedPeerFields: Record<Direction, Record<string, string>> = {
  ingress: {
    fromRequires: "fromRequires",
    fromGroups: "fromGroups",
    fromNodes: "fromNodes",
  },
  egress: {
    toRequires: "toRequires",
    toServices: "toServices",
    toFQDNs: "toFQDNs (DNS names)",
    toGroups: "toGroups",
    toNodes: "toNodes",
  },
};

/** The labels of a pod as Cilium's selectors see them: its own, its namespace and namespace labels, its service account. */
const identityOf = (endpoint: PodEndpoint, context: EvaluationContext): Labels => {
  const namespaceLabels = context.namespaceLabels(endpoint.namespace) ?? {};

  return {
    ...endpoint.labels,
    [namespaceLabel]: endpoint.namespace,
    ...Object.fromEntries(
      Object.entries(namespaceLabels).map(([key, value]) => [`${namespaceLabelsPrefix}${key}`, value]),
    ),
    ...(endpoint.serviceAccount ? { [serviceAccountLabel]: endpoint.serviceAccount } : {}),
  };
};

/** A selector key without its source, `k8s:app` as `app`; undefined for a source other than Kubernetes. */
const keyOf = (key: string) => {
  const match = /^([a-z0-9-]+):(.*)$/.exec(key);

  if (!match) return key;

  return match[1] === "k8s" || match[1] === "any" ? match[2] : undefined;
};

const normalize = (selector: LabelSelector | undefined): LabelSelector | undefined => {
  const matchLabels: Record<string, string> = {};

  for (const [key, value] of Object.entries(selector?.matchLabels ?? {})) {
    const plain = keyOf(key);

    if (plain === undefined) return undefined;
    matchLabels[plain] = String(value);
  }

  const matchExpressions = [];

  for (const expression of selector?.matchExpressions ?? []) {
    const plain = keyOf(expression.key);

    if (plain === undefined) return undefined;
    matchExpressions.push({ ...expression, key: plain });
  }

  return { matchLabels, matchExpressions };
};

const namesNamespace = (selector: LabelSelector) =>
  Object.keys(selector.matchLabels ?? {}).includes(namespaceLabel) ||
  (selector.matchExpressions ?? []).some(({ key }) => key === namespaceLabel);

const describeEndpointSelector = (raw: LabelSelector, namespace: string | undefined) => {
  const selector = normalize(raw) ?? raw;
  const { [namespaceLabel]: named, ...matchLabels } = (selector.matchLabels ?? {}) as Record<string, string>;
  const rest = { ...selector, matchLabels };
  const where = named
    ? ` in ${named}`
    : namesNamespace(selector)
      ? ""
      : namespace !== undefined
        ? ` in ${namespace}`
        : " in every namespace";

  return isEmptySelector(rest) ? `every pod${where}` : `pods with ${describeSelector(rest)}${where}`;
};

const describePorts = (portRules: readonly PortRule[] | undefined) => {
  const ports = (portRules ?? []).flatMap((rule) => rule.ports ?? []);

  if (!portRules?.length) return "every port";

  return ports
    .map(({ port, endPort, protocol }) => {
      const name = !protocol || protocol === "ANY" ? "TCP/UDP/SCTP" : protocol;

      if (port === undefined || String(port) === "0") return `every ${name} port`;

      return endPort ? `${name} ${port}-${endPort}` : `${name} ${port}`;
    })
    .join(", ");
};

const portRulesMatch = (portRules: readonly PortRule[] | undefined, connection: Connection) => {
  if (!portRules?.length) return { matched: true };

  const { port: query, destination } = connection;

  for (const rule of portRules) {
    const ports = rule.ports?.length ? rule.ports : [{}];

    for (const { port, endPort, protocol } of ports) {
      const wanted = !protocol || protocol === "ANY" ? undefined : protocol.toUpperCase();

      if (wanted && wanted !== query.protocol) continue;

      const text = port === undefined ? "0" : String(port);
      let matched: boolean;

      if (text === "0") matched = true;
      else if (query.port === undefined) matched = false;
      else if (/^\d+$/.test(text)) {
        matched = endPort ? query.port >= Number(text) && query.port <= endPort : query.port === Number(text);
      } else matched = namedPortMatches(destination, text, query);

      if (matched) {
        const l7 = Object.keys(rule.rules ?? {});

        return {
          matched: true,
          ...(l7.length || rule.serverNames?.length
            ? {
                caveat: `allowed at layer 4; its ${[...l7, ...(rule.serverNames?.length ? ["serverNames"] : [])].join(", ")} rules then filter what passes, which Freelens does not evaluate`,
              }
            : {}),
        };
      }
    }
  }

  return { matched: false };
};

const entityMatches = (entity: string, other: Endpoint) => {
  if (entity === "all") return true;
  if (other.type === "pod") return entity === "cluster";

  return entity === "world" || entity === "world-ipv4" || entity === "world-ipv6";
};

const compileRule = (
  rule: Rule,
  index: number,
  direction: Direction,
  action: RuleAction,
  namespace: string | undefined,
): CompiledRule => {
  const from = direction === "ingress" ? "from" : "to";
  const endpointSelectors: LabelSelector[] | undefined = rule[`${from}Endpoints`];
  const entities: string[] | undefined = rule[`${from}Entities`];
  const cidrs: string[] | undefined = rule[`${from}CIDR`];
  const cidrSets: CidrRule[] | undefined = rule[`${from}CIDRSet`];
  const portRules: PortRule[] | undefined = rule.toPorts;
  const unevaluated = Object.entries(unevaluatedPeerFields[direction])
    .filter(([field]) => rule[field] !== undefined)
    .map(([, label]) => label);
  const hasPeers = [endpointSelectors, entities, cidrs, cidrSets].some((field) => field !== undefined);
  const peerTexts = [
    ...(endpointSelectors ?? []).map((selector) => describeEndpointSelector(selector, namespace)),
    ...(entities ?? []).map((entity) => `the ${entity} entity`),
    ...(cidrs ?? []),
    ...(cidrSets ?? []).map(
      (set) => `${set.cidr ?? set.cidrGroupRef}${set.except?.length ? ` except ${set.except.join(", ")}` : ""}`,
    ),
    ...unevaluated,
  ];
  const onlyIcmp = rule.icmps !== undefined && !portRules;

  return {
    index,
    action,
    text: `${from} ${peerTexts.join("; or ") || (portRules ? "anywhere" : "nothing")}, on ${onlyIcmp ? "ICMP" : describePorts(portRules)}`,
    match: (connection, context): RuleMatch => {
      const { peer } = sidesOf(connection, direction);

      if (onlyIcmp) return { matched: false, miss: "port", why: "it applies only to ICMP" };

      // A rule with neither peers nor ports is Cilium's way to deny everything.
      if (!hasPeers && !portRules && !unevaluated.length)
        return { matched: false, miss: "peer", why: "it allows nothing" };

      let peerMatched = !hasPeers && !unevaluated.length;
      let why: string | undefined;

      for (const selector of endpointSelectors ?? []) {
        const normalized = normalize(selector);

        if (!normalized) {
          why ??= "it selects by labels of a source other than Kubernetes";
          continue;
        }

        if (peer.type !== "pod") {
          why ??= `${peer.cidr} is not a pod`;
          continue;
        }

        if (namespace !== undefined && !namesNamespace(normalized) && peer.namespace !== namespace) {
          why ??= `the pod is in ${peer.namespace}, the rule selects pods in ${namespace}`;
          continue;
        }

        if (labelsMatch(normalized, identityOf(peer, context))) {
          peerMatched = true;
          break;
        }

        why ??= `the pod is not one of ${describeEndpointSelector(selector, namespace)}`;
      }

      if (!peerMatched && entities?.some((entity) => entityMatches(entity, peer))) peerMatched = true;
      else if (!peerMatched && entities) why ??= `it is not one of the entities ${entities.join(", ")}`;

      for (const cidr of [...(cidrs ?? []).map((text): CidrRule => ({ cidr: text })), ...(cidrSets ?? [])]) {
        if (peerMatched) break;

        if (!cidr.cidr) {
          why ??= "a CIDR group is not evaluated";
          continue;
        }

        if (peer.type === "pod") {
          why ??= "Cilium's CIDR rules do not apply to pods";
          continue;
        }

        const result = addressMatch(peer, cidr.cidr, cidr.except);

        peerMatched = result.matched;
        why ??= result.why;
      }

      if (!peerMatched) {
        return {
          matched: false,
          miss: "peer",
          why,
          ...(unevaluated.length ? { unevaluated: unevaluated.join(", ") } : {}),
        };
      }

      const ports = portRulesMatch(portRules, connection);

      if (!ports.matched)
        return { matched: false, miss: "port", why: `it applies only to ${describePorts(portRules)}` };

      return { matched: true, ...(ports.caveat ? { caveat: ports.caveat } : {}) };
    },
  };
};

const specsOf = (policy: RawPolicy): Rule[] => [
  ...(policy.spec ? [policy.spec] : []),
  ...(Array.isArray(policy.specs) ? policy.specs : []),
];

const compile = (
  policy: RawPolicy,
  spec: Rule,
  kind: "CiliumNetworkPolicy" | "CiliumClusterwideNetworkPolicy",
  part: number,
  parts: number,
): CompiledPolicy => {
  const namespace = kind === "CiliumNetworkPolicy" ? (policy.metadata.namespace ?? "") : undefined;
  const selector: LabelSelector | undefined = spec.endpointSelector;
  const normalized = normalize(selector);
  const unevaluated: string[] = [];
  const rules = (field: string, direction: Direction, action: RuleAction) =>
    ((spec[field] ?? []) as Rule[]).map((rule, index) => compileRule(rule ?? {}, index, direction, action, namespace));
  const defaultDeny = spec.enableDefaultDeny ?? {};
  const has = (field: string) => ((spec[field] as unknown[] | undefined)?.length ?? 0) > 0;
  const ingressRules = rules("ingress", "ingress", "allow");
  const egressRules = rules("egress", "egress", "allow");
  const ingressDeny = rules("ingressDeny", "ingress", "deny");
  const egressDeny = rules("egressDeny", "egress", "deny");

  if (!selector && spec.nodeSelector) unevaluated.push("a node selector (host policy)");
  if (selector && !normalized) unevaluated.push("an endpoint selector on labels of a source other than Kubernetes");

  return {
    ref: {
      kind,
      name: parts > 1 ? `${policy.metadata.name} (spec ${part + 1})` : policy.metadata.name,
      ...(namespace !== undefined ? { namespace } : {}),
    },
    tier: "policy",
    order: kubernetesPolicyOrder,
    ...(namespace !== undefined ? { namespace } : {}),
    selects: (endpoint, context) =>
      normalized !== undefined &&
      (namespace === undefined || endpoint.namespace === namespace) &&
      labelsMatch(normalized, identityOf(endpoint, context)),
    isolates: {
      ingress: (has("ingress") || has("ingressDeny")) && defaultDeny.ingress !== false,
      egress: (has("egress") || has("egressDeny")) && defaultDeny.egress !== false,
    },
    affects: { ingress: has("ingress") || has("ingressDeny"), egress: has("egress") || has("egressDeny") },
    rules: { ingress: ingressRules, egress: egressRules },
    denyRules: { ingress: ingressDeny, egress: egressDeny },
    selectorText: selector ? describeEndpointSelector(selector, namespace) : "no pods (a host policy)",
    unevaluated,
    ...(selector ? {} : { skipped: "it selects nodes, not pods" }),
  };
};

const compileAll = (policy: RawPolicy, kind: "CiliumNetworkPolicy" | "CiliumClusterwideNetworkPolicy") => {
  const specs = specsOf(policy);

  return specs.map((spec, index) => compile(policy, spec, kind, index, specs.length));
};

export const compileCiliumNetworkPolicy = (policy: RawPolicy) => compileAll(policy, "CiliumNetworkPolicy");

export const compileCiliumClusterwideNetworkPolicy = (policy: RawPolicy) =>
  compileAll(policy, "CiliumClusterwideNetworkPolicy");
