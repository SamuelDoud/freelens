/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { conditionOf, namespacedName } from "./gateway-api";
import { displayHostname } from "./hostnames";
import { backendsOf, reportedParentConditions } from "./topology";

import type { GatewayObject, ReferenceGrantObject, RouteObject, ServiceLookup } from "./gateway-api";
import type { RouteAnswer, RouteCandidate } from "./route-for";

export interface WinningBackend {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly port?: number;
  readonly weight: number;
  /** What is wrong with it, if anything: then it gets no traffic. */
  readonly problem?: string;
  readonly crossNamespaceGrant?: string;
}

/** The backends of the winning rule, with what stops any of them from getting traffic. */
export const backendsOfRule = (
  route: RouteObject,
  ruleIndex: number,
  grants: readonly ReferenceGrantObject[],
  service: (namespace: string, name: string) => ServiceLookup | undefined,
): WinningBackend[] =>
  backendsOf(route, grants)
    .filter((backend) => backend.ruleIndex === ruleIndex)
    .map((backend) => {
      const lookup =
        backend.kind === "Service" && backend.group === "" ? service(backend.namespace, backend.ref.name) : undefined;
      const problem =
        backend.notPermitted ??
        (lookup?.state === "missing"
          ? `there is no Service ${backend.namespace}/${backend.ref.name}`
          : lookup?.state === "found" &&
              backend.ref.port !== undefined &&
              lookup.service.spec?.type !== "ExternalName" &&
              !(lookup.service.spec?.ports ?? []).some((port) => port.port === backend.ref.port)
            ? `the Service has no port ${backend.ref.port}`
            : undefined);

      return {
        kind: backend.kind,
        namespace: backend.namespace,
        name: backend.ref.name,
        ...(backend.ref.port !== undefined ? { port: backend.ref.port } : {}),
        weight: backend.ref.weight ?? 1,
        ...(problem ? { problem } : {}),
        ...(backend.grant
          ? { crossNamespaceGrant: namespacedName(backend.grant.metadata.namespace, backend.grant.metadata.name) }
          : {}),
      };
    });

const conditionsText = (conditions: readonly { type: string; status: string; reason?: string }[]) =>
  conditions.map(({ type, status, reason }) => `${type}: ${status}${reason ? ` (${reason})` : ""}`).join(", ");

const candidateText = (candidate: RouteCandidate) =>
  `${candidate.route.kind} ${namespacedName(candidate.route.metadata.namespace, candidate.route.metadata.name)} rule ${candidate.ruleIndex + 1}${candidate.match ? ` (${candidate.match})` : ""}: ${candidate.why ?? ""}`;

const gatewayText = (gateway: GatewayObject) => {
  const conditions = (gateway.status?.conditions ?? []).filter(
    ({ type }) => type === "Accepted" || type === "Programmed",
  );

  return `Gateway ${namespacedName(gateway.metadata.namespace, gateway.metadata.name)}${conditions.length ? ` (${conditionsText(conditions)})` : " (no status reported)"}`;
};

/** The answer as text, for the AI tool. */
export const describeRouteAnswer = (
  answer: RouteAnswer,
  grants: readonly ReferenceGrantObject[],
  service: (namespace: string, name: string) => ServiceLookup | undefined,
) => {
  const request = `${answer.method} ${answer.host}${answer.port !== undefined ? `:${answer.port}` : ""}${answer.path}`;

  const unserved = answer.unserved.map(
    ({ gateway, reason }) =>
      `Gateway ${namespacedName(gateway.metadata.namespace, gateway.metadata.name)} has a listener for the host but serves nothing: ${reason}.`,
  );

  if (answer.entries.length === 0) {
    return [
      `${request}: no HTTP or HTTPS listener of any Gateway takes the host ${answer.host}${answer.port !== undefined ? ` on port ${answer.port}` : ""}.`,
      ...unserved,
    ].join("\n");
  }

  const sections = answer.entries.map((entry) => {
    const { gateway, listener, winner } = entry;
    const listenerStatus = gateway.status?.listeners?.find(({ name }) => name === listener.name);
    const lines = [
      `${gatewayText(gateway)}, listener ${listener.name} (${listener.protocol} :${listener.port} ${displayHostname(listener.hostname)}${listenerStatus?.conditions?.length ? `; ${conditionsText(listenerStatus.conditions)}` : ""}):`,
    ];

    if (!winner) {
      lines.push("  No route rule matches: the request gets a 404.");
    } else {
      const { route } = winner;
      const conditions = (route.spec?.parentRefs ?? [])
        .filter(
          (ref) =>
            (ref.namespace ?? route.metadata.namespace) === gateway.metadata.namespace &&
            ref.name === gateway.metadata.name,
        )
        .flatMap((ref) => reportedParentConditions(route, ref));
      const accepted = conditionOf(conditions, "Accepted");
      const resolvedRefs = conditionOf(conditions, "ResolvedRefs");
      const backends = backendsOfRule(route, winner.ruleIndex, grants, service);
      const usable = backends.filter((backend) => !backend.problem && backend.weight > 0);

      lines.push(
        `  Served by HTTPRoute ${namespacedName(route.metadata.namespace, route.metadata.name)}, rule ${winner.ruleIndex + 1} (${winner.match}), hostname ${displayHostname(winner.hostname)}.`,
      );
      lines.push(
        `  Route status for this Gateway: ${[accepted, resolvedRefs].some(Boolean) ? conditionsText([accepted, resolvedRefs].filter((condition) => condition !== undefined)) : "none reported"}.`,
      );
      lines.push(
        backends.length
          ? `  Backends: ${backends
              .map(
                (backend) =>
                  `${backend.kind} ${backend.namespace}/${backend.name}${backend.port !== undefined ? `:${backend.port}` : ""} weight ${backend.weight}${backend.crossNamespaceGrant ? ` (allowed by ReferenceGrant ${backend.crossNamespaceGrant})` : ""}${backend.problem ? ` — not used: ${backend.problem}` : ""}`,
              )
              .join("; ")}.`
          : "  The rule has no backends.",
      );

      if (usable.length === 0) {
        lines.push(
          "  No backend of the rule can take the request: it gets an error (HTTP 500), unless a filter of the rule answers it.",
        );
      }

      if (entry.implementationSpecific) {
        lines.push("  A regular-expression path decides the order here, which is up to the implementation.");
      }
    }

    if (entry.candidates.length) {
      lines.push(
        "  Other candidates:",
        ...entry.candidates.map((candidate) => `  - ${candidateText(candidate)}`),
        ...(entry.omitted ? [`  - and ${entry.omitted} more`] : []),
      );
    }

    if (entry.otherHostRoutes) {
      lines.push(`  ${entry.otherHostRoutes} other routes on the listener serve only other hostnames.`);
    }

    if (entry.passedOver.length) {
      lines.push(
        `  Listeners that also take the host, less specifically: ${entry.passedOver.map(({ name }) => name).join(", ")}.`,
      );
    }

    return lines.join("\n");
  });

  return [request, ...sections, ...(unserved.length ? [unserved.join("\n")] : [])].join("\n\n");
};
