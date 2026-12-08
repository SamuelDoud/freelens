/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { toKubeRequestError } from "../../change-records/renderer/kube-access";
import { describeVerdict } from "../common/describe";
import { evaluateConnection } from "../common/evaluate";
import { portsToAsk } from "../common/flows";
import { describeEndpoint } from "../common/model";
import { podEndpointOf } from "../common/pods";

import type { EndpointSpec } from "../common/endpoint-text";
import type { Verdict } from "../common/evaluate";
import type { Endpoint, PortQuery, Protocol } from "../common/model";
import type { ReachabilitySource, ReachabilityStatus } from "./reachability-source.injectable";

export interface CheckRequest {
  readonly from: EndpointSpec;
  readonly to: EndpointSpec;
  readonly protocol: Protocol;
  /** Unset: each port the destination's containers declare. */
  readonly port?: number;
}

export interface CheckAnswer {
  readonly source: Endpoint;
  readonly destination: Endpoint;
  /** One per port asked. */
  readonly verdicts: readonly Verdict[];
  /** For a source whose egress policies select it: whether it can still reach the cluster DNS. */
  readonly dns?: Verdict;
}

/** An end of a connection as the evaluator takes it: a named pod is read, by GET. */
export const resolveEndpoint = async (source: ReachabilitySource, spec: EndpointSpec): Promise<Endpoint> => {
  switch (spec.type) {
    case "address":
      return { type: "external", cidr: spec.cidr };
    case "labels":
      return { type: "pod", namespace: spec.namespace, labels: spec.labels, ips: [], ports: [] };
    case "pod":
      try {
        return podEndpointOf(await source.readPod(spec.namespace, spec.name));
      } catch (error) {
        const failure = toKubeRequestError(error);

        throw new Error(
          failure.code === 404
            ? `There is no pod ${spec.name} in ${spec.namespace}.`
            : `The pod ${spec.namespace}/${spec.name} could not be read: ${failure.message}`,
        );
      }
  }
};

/** Evaluates a connection on each port asked, with the source's DNS when its egress is restricted. */
export const evaluateCheck = (
  source: ReachabilitySource,
  from: Endpoint,
  to: Endpoint,
  request: Pick<CheckRequest, "protocol" | "port">,
  dnsPods: readonly Endpoint[],
): CheckAnswer => {
  const set = source.policies.get();
  const asked: readonly PortQuery[] =
    request.port !== undefined || to.type !== "pod"
      ? [{ protocol: request.protocol, ...(request.port !== undefined ? { port: request.port } : {}) }]
      : portsToAsk(to, undefined);
  const verdicts = asked.map((port) =>
    evaluateConnection(set, { source: from, destination: to, port }, source.context),
  );
  const [dnsPod] = dnsPods;
  const restricted = verdicts[0]?.egress.applies && verdicts[0].egress.selectedBy.length > 0;
  const dns =
    restricted && dnsPod && dnsPod !== to
      ? evaluateConnection(
          set,
          { source: from, destination: dnsPod, port: { protocol: "UDP", port: 53 } },
          source.context,
        )
      : undefined;

  return { source: from, destination: to, verdicts, ...(dns ? { dns } : {}) };
};

export const runCheck = async (source: ReachabilitySource, request: CheckRequest): Promise<CheckAnswer> => {
  const [from, to, dnsPods] = await Promise.all([
    resolveEndpoint(source, request.from),
    resolveEndpoint(source, request.to),
    source.dnsPods(),
  ]);

  return evaluateCheck(source, from, to, request, dnsPods);
};

/** What applies to every answer: whether the plugin enforces it, and what the cluster serves that is not evaluated. */
export const answerNotes = (status: ReachabilityStatus) => [
  ...(status.plugin && status.plugin.enforcement !== "enforces" ? [status.plugin.note] : []),
  ...status.notEvaluated.map(
    (kind) => `The cluster serves ${kind}, which is not evaluated: it may change these answers.`,
  ),
  ...status.truncated.map((part) => `Only part of the policies was read (${part}): the answers may miss the rest.`),
  ...status.failures.map((failure) => `A list of policies failed: ${failure}`),
];

/** An answer as the AI chat reads it. */
export const describeAnswer = (answer: CheckAnswer, status: ReachabilityStatus) => {
  const lines = answer.verdicts.flatMap((verdict) => [...describeVerdict(verdict), ""]);

  if (answer.dns) {
    lines.push(
      `DNS: ${describeEndpoint(answer.source)} ${answer.dns.allowed ? "can" : "cannot"} reach the cluster DNS (${describeEndpoint(answer.dns.destination)}) on UDP 53.`,
    );
  }

  if (
    answer.destination.type === "pod" &&
    answer.destination.name &&
    answer.verdicts.some(({ port }) => port.port === undefined)
  ) {
    lines.push(
      "The destination declares no ports, so only rules that allow every port counted. Give a port to check one.",
    );
  }

  const bare = [answer.source, answer.destination].filter(
    (end) => end.type === "pod" && !end.name && Object.keys(end.labels).length === 0,
  );

  if (bare.length) {
    lines.push(
      `${bare.map(describeEndpoint).join(" and ")} stands for a pod with no labels, which policies that select by labels do not select. Give a pod's name or its labels ("namespace:app=web") to check that pod.`,
    );
  }

  const kinds = status.kinds.filter(({ count }) => count > 0).map(({ kind, count }) => `${count} ${kind}`);

  lines.push(`Policies evaluated: ${kinds.length ? kinds.join(", ") : "none in the cluster"}.`);
  lines.push(status.plugin ? `Network plugin: ${status.plugin.note}` : "Network plugin: not known yet.");

  for (const note of answerNotes(status)) if (note !== status.plugin?.note) lines.push(note);

  return lines.join("\n");
};
