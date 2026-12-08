/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cidrContains, cidrOverlaps, parseCidr } from "./ip";

import type { Endpoint, Labels, PodEndpoint, PolicyRef, PortQuery, Protocol } from "./model";

// Every policy kind compiles to one shape, which the evaluator walks tier by tier.

export type Direction = "ingress" | "egress";

export type RuleAction = "allow" | "deny" | "pass" | "log";

export interface EvaluationContext {
  /** A namespace's labels, or undefined when the namespace is not known. */
  namespaceLabels(name: string): Labels | undefined;
}

/** One connection: who opens it, who takes it, on which port. */
export interface Connection {
  readonly source: Endpoint;
  readonly destination: Endpoint;
  readonly port: PortQuery;
}

export interface RuleMatch {
  readonly matched: boolean;
  /** Why it did not match: the peer, or the peer matched and the port did not. */
  readonly miss?: "peer" | "port";
  /** For a miss, the closest reason; for a match, what matched when that needs saying. */
  readonly why?: string;
  /** What the rule has that the evaluator does not model; the rule then does not count. */
  readonly unevaluated?: string;
  /** Said with a match: what still applies after it, such as Cilium's HTTP rules. */
  readonly caveat?: string;
}

export interface CompiledRule {
  /** Its place among the policy's rules of a direction, from 0. */
  readonly index: number;
  readonly name?: string;
  readonly action: RuleAction;
  /** The rule in words: its peers and ports. */
  readonly text: string;
  match(connection: Connection, context: EvaluationContext): RuleMatch;
}

/**
 * The tiers in the order they decide: AdminNetworkPolicy, then the policies of the namespaces
 * (NetworkPolicy, Cilium, Calico), then BaselineAdminNetworkPolicy.
 */
export type Tier = "admin" | "policy" | "baseline";

export interface CompiledPolicy {
  readonly ref: PolicyRef;
  readonly tier: Tier;
  /** The order within the tier, lowest first: an AdminNetworkPolicy's priority, a Calico policy's order. */
  readonly order: number;
  /** For a namespaced policy, its namespace: only pods there can be selected. */
  readonly namespace?: string;
  selects(endpoint: PodEndpoint, context: EvaluationContext): boolean;
  /** The directions it isolates a pod it selects in: then whatever its rules do not allow is denied. */
  readonly isolates: Readonly<Record<Direction, boolean>>;
  /** The directions its rules apply to. */
  readonly affects: Readonly<Record<Direction, boolean>>;
  readonly rules: Readonly<Record<Direction, readonly CompiledRule[]>>;
  /** Cilium's deny rules, which win over every allow rule of the tier. */
  readonly denyRules?: Readonly<Record<Direction, readonly CompiledRule[]>>;
  /** The selected pods in words, for the policy's picture. */
  readonly selectorText: string;
  /** What the policy has that the evaluator does not model. */
  readonly unevaluated: readonly string[];
  /** Set when the evaluator leaves the whole policy out, with why. */
  readonly skipped?: string;
}

/** The pod whose policies a direction asks about, and the other end. */
export const sidesOf = (connection: Connection, direction: Direction) =>
  direction === "ingress"
    ? { subject: connection.destination, peer: connection.source }
    : { subject: connection.source, peer: connection.destination };

export const protocolOf = (value: unknown, fallback: Protocol | undefined = "TCP"): Protocol | undefined => {
  if (value === undefined || value === null || value === "") return fallback;

  const text = String(value).toUpperCase();

  return text === "TCP" || text === "UDP" || text === "SCTP" ? text : undefined;
};

/**
 * Whether an endpoint's address lies in a range, less some ranges. A pod matches by any of its IPs;
 * a range given as an endpoint only when the whole of it is inside.
 */
export const addressMatch = (
  endpoint: Endpoint,
  cidrText: string,
  except: readonly string[] = [],
): { matched: boolean; why?: string } => {
  const block = parseCidr(cidrText);

  if (!block) return { matched: false, why: `${cidrText} is not a valid CIDR` };

  const excluded = except.map(parseCidr).filter((range) => range !== undefined);
  const ranges =
    endpoint.type === "external"
      ? [parseCidr(endpoint.cidr)].filter((range) => range !== undefined)
      : endpoint.ips.map(parseCidr).filter((range) => range !== undefined);

  if (ranges.length === 0) {
    return {
      matched: false,
      why: endpoint.type === "pod" ? "the pod's IP is not known" : `${endpoint.cidr} is not a valid address`,
    };
  }

  for (const range of ranges) {
    if (cidrContains(block, range) && !excluded.some((out) => cidrOverlaps(out, range))) return { matched: true };
  }

  const partly = ranges.some((range) => cidrOverlaps(block, range));
  const shown = endpoint.type === "external" ? endpoint.cidr : endpoint.ips.join(", ");

  return {
    matched: false,
    why: partly
      ? `${shown} is only partly inside ${cidrText}${except.length ? ` except ${except.join(", ")}` : ""}`
      : `${shown} is not in ${cidrText}`,
  };
};

/** A port given by name, resolved on the pod that takes the connection. */
export const namedPortMatches = (destination: Endpoint, name: string, query: PortQuery, protocol?: Protocol) => {
  if (destination.type !== "pod" || query.port === undefined) return false;

  return destination.ports.some(
    (port) =>
      port.name === name &&
      port.port === query.port &&
      port.protocol === query.protocol &&
      (protocol === undefined || port.protocol === protocol),
  );
};
