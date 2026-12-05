/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { conditionOf, createdAt, namespacedName } from "./gateway-api";
import { compareSpecificity, displayHostname, hostnameMatches, hostnameSpecificity, splitHostPort } from "./hostnames";
import {
  compareRanks,
  describeMatch,
  matchesOf,
  missHttpMatch,
  pathOf,
  rankOf,
  splitPathQuery,
  whyRanksBelow,
} from "./matching";
import { isAttached } from "./topology";

import type { GatewayClassObject, GatewayObject, Listener, RouteObject, TrafficInputs } from "./gateway-api";
import type { HttpRequestParts, MatchRank } from "./matching";
import type { Attachment } from "./topology";

// "Which route serves this request?" for HTTPRoutes, by the precedence the Gateway API
// specification sets: the most specific listener hostname on a port; across the routes of that
// listener, the most specific route hostname, then the path (Exact over PathPrefix, the longer
// prefix first), the method, the number of header matches and of query parameter matches; then
// the oldest route, then the first by "namespace/name"; within a route, its first rule.

export interface RouteRequest {
  /** The host, optionally with a port ("shop.example.com:8443") or a scheme ("https://shop.example.com"). */
  readonly host: string;
  /** The path, optionally with a query ("/cart?id=1"). Default "/". */
  readonly path?: string;
  /** Default GET. */
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RouteCandidate {
  readonly route: RouteObject;
  readonly ruleIndex: number;
  /** The index of the match of the rule that the request meets, -1 for a rule without matches. */
  readonly matchIndex: number;
  readonly match: string;
  /** The route's hostname that takes the host; "" for any host. */
  readonly hostname: string;
  /** Why it does not serve the request: it does not match, or another candidate takes precedence. */
  readonly why?: string;
}

/** One way into the cluster for the request: a Gateway's listener on a port, and what it does with the request. */
export interface RouteEntry {
  readonly gateway: GatewayObject;
  readonly listener: Listener;
  /** Other listeners of the Gateway on the port that take the host, less specifically. */
  readonly passedOver: readonly Listener[];
  readonly winner?: RouteCandidate;
  /** The candidates that lost, best first, then the rules that do not match. */
  readonly candidates: readonly RouteCandidate[];
  readonly omitted: number;
  /** How many routes on the listener serve only other hostnames. */
  readonly otherHostRoutes: number;
  /** Set when the order between the winner and the next candidate depends on the implementation. */
  readonly implementationSpecific?: boolean;
}

export interface RouteAnswer {
  readonly host: string;
  readonly port?: number;
  readonly path: string;
  readonly method: string;
  readonly entries: readonly RouteEntry[];
  /** Gateways with a listener for the host that serve nothing, with why. */
  readonly unserved: readonly { readonly gateway: GatewayObject; readonly reason: string }[];
}

const maxCandidates = 20;

const httpProtocols = new Set(["HTTP", "HTTPS"]);

interface Ranked extends RouteCandidate {
  readonly specificity: readonly [number, number];
  readonly rank: MatchRank;
  readonly pathText: string;
}

const routeName = (route: RouteObject) => namespacedName(route.metadata.namespace, route.metadata.name);

const candidateOf = ({ route, ruleIndex, matchIndex, match, hostname }: Ranked): RouteCandidate => ({
  route,
  ruleIndex,
  matchIndex,
  match,
  hostname,
});

const compareRanked = (left: Ranked, right: Ranked) =>
  compareSpecificity(left.specificity, right.specificity) ||
  compareRanks(left.rank, right.rank) ||
  createdAt(left.route.metadata) - createdAt(right.route.metadata) ||
  routeName(left.route).localeCompare(routeName(right.route)) ||
  left.ruleIndex - right.ruleIndex;

const whyLost = (loser: Ranked, winner: Ranked) => {
  if (compareSpecificity(loser.specificity, winner.specificity) !== 0) {
    return `the hostname ${displayHostname(winner.hostname)} of ${routeName(winner.route)} is more specific than ${displayHostname(loser.hostname)}`;
  }

  const byMatch = whyRanksBelow(loser.rank, winner.rank, loser.pathText, winner.pathText);

  if (byMatch) return byMatch;

  if (loser.route !== winner.route) {
    return createdAt(loser.route.metadata) !== createdAt(winner.route.metadata)
      ? `an equal match of the older ${routeName(winner.route)} takes precedence`
      : `an equal match of ${routeName(winner.route)}, first by name, takes precedence`;
  }

  return `rule ${winner.ruleIndex + 1} of the same route comes first`;
};

/** Why a Gateway serves no traffic at all: its class does not exist, or the controller refuses it. */
export const whyGatewayUnserved = (gateway: GatewayObject, classes: readonly GatewayClassObject[]) => {
  const className = gateway.spec?.gatewayClassName ?? "";
  const accepted = conditionOf(gateway.status?.conditions, "Accepted");

  if (!classes.some((gatewayClass) => gatewayClass.metadata.name === className)) {
    return `there is no GatewayClass ${className}`;
  }

  return accepted?.status === "False"
    ? `the controller does not accept it (${accepted.reason ?? "no reason"})`
    : undefined;
};

/** Which rule of which HTTPRoute serves a request, on every Gateway listener that takes it. */
export const routeFor = (
  inputs: Pick<TrafficInputs, "gateways" | "gatewayClasses">,
  attachments: readonly Attachment[],
  request: RouteRequest,
): RouteAnswer => {
  const { host, port } = splitHostPort(request.host);
  const { path, query } = splitPathQuery(request.path);
  const method = (request.method || "GET").toUpperCase();
  const parts: HttpRequestParts = {
    path,
    method,
    query,
    headers: new Map(Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])),
  };
  const entries: RouteEntry[] = [];
  const unserved: RouteAnswer["unserved"][number][] = [];

  for (const gateway of inputs.gateways) {
    const byPort = new Map<number, Listener[]>();

    for (const listener of gateway.spec?.listeners ?? []) {
      if (!httpProtocols.has(listener.protocol)) continue;
      if (port !== undefined && listener.port !== port) continue;
      if (!hostnameMatches(listener.hostname, host)) continue;

      byPort.set(listener.port, [...(byPort.get(listener.port) ?? []), listener]);
    }

    const reason = byPort.size ? whyGatewayUnserved(gateway, inputs.gatewayClasses) : undefined;

    if (reason) {
      unserved.push({ gateway, reason });
      continue;
    }

    for (const listeners of byPort.values()) {
      const [listener, ...passedOver] = [...listeners].sort((left, right) =>
        compareSpecificity(hostnameSpecificity(left.hostname), hostnameSpecificity(right.hostname)),
      );
      const ranked: Ranked[] = [];
      const missed: RouteCandidate[] = [];
      let otherHostRoutes = 0;

      for (const attachment of attachments) {
        if (attachment.gateway !== gateway || attachment.listener !== listener || attachment.route.kind !== "HTTPRoute")
          continue;
        if (!isAttached(attachment)) continue;

        const { route } = attachment;
        const hostname = attachment.hostnames
          .filter((candidate) => hostnameMatches(candidate, host))
          .sort((left, right) => compareSpecificity(hostnameSpecificity(left), hostnameSpecificity(right)))[0];

        if (hostname === undefined) {
          otherHostRoutes += 1;
          continue;
        }

        (route.spec?.rules ?? []).forEach((rule, ruleIndex) => {
          const matches = matchesOf(rule);
          let best: { matchIndex: number; rank: MatchRank } | undefined;
          let firstMiss: string | undefined;

          matches.forEach((match, matchIndex) => {
            const miss = missHttpMatch(match, parts);

            if (miss) {
              firstMiss ??= miss;

              return;
            }

            const rank = rankOf(match);

            if (!best || compareRanks(rank, best.rank) < 0)
              best = { matchIndex: rule.matches?.length ? matchIndex : -1, rank };
          });

          if (best) {
            const match = matches[Math.max(best.matchIndex, 0)];

            ranked.push({
              route,
              ruleIndex,
              matchIndex: best.matchIndex,
              match: describeMatch("HTTPRoute", match),
              hostname,
              specificity: hostnameSpecificity(hostname),
              rank: best.rank,
              pathText: pathOf(match).value,
            });
          } else {
            missed.push({
              route,
              ruleIndex,
              matchIndex: -1,
              match: matches.map((match) => describeMatch("HTTPRoute", match)).join(" or "),
              hostname,
              why: firstMiss,
            });
          }
        });
      }

      ranked.sort(compareRanked);

      const [winner, ...losers] = ranked;
      const candidates = [
        ...losers.map((loser) => ({ ...candidateOf(loser), why: whyLost(loser, winner) })),
        ...missed,
      ];
      const implementationSpecific =
        winner !== undefined && [winner, losers[0]].some((candidate) => candidate && candidate.rank.pathKind === 0);

      entries.push({
        gateway,
        listener,
        passedOver,
        ...(winner ? { winner: candidateOf(winner) } : {}),
        candidates: candidates.slice(0, maxCandidates),
        omitted: Math.max(0, candidates.length - maxCandidates),
        otherHostRoutes,
        ...(implementationSpecific ? { implementationSpecific } : {}),
      });
    }
  }

  return { host, ...(port !== undefined ? { port } : {}), path, method, entries, unserved };
};
