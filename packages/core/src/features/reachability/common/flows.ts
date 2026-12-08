/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { evaluateConnection, policiesSelecting } from "./evaluate";
import { describePolicyRef, describePort } from "./model";

import type { EvaluationContext } from "./compiled";
import type { PolicySet } from "./evaluate";
import type { PodEndpoint, PortQuery } from "./model";

// The namespace matrix and the graph of allowed flows, computed in a Web Worker from pods read for
// the purpose. Pods of one workload with the same labels and ports have the same answers, so each
// such group is evaluated once.

export const maxMatrixPods = 50;
export const maxGraphGroups = 100;
export const maxGraphEdges = 600;

export interface FlowPod {
  readonly endpoint: PodEndpoint;
  /** The workload that owns it, such as its Deployment, or the pod itself. */
  readonly workload: string;
}

export interface FlowGroup {
  readonly id: string;
  readonly namespace: string;
  readonly workload: string;
  readonly pods: number;
  /** One of its pods, by name, to check from or to. */
  readonly sample: string;
  /** The policies that isolate it, per direction; empty when it is open. */
  readonly isolatedBy: { readonly ingress: readonly string[]; readonly egress: readonly string[] };
}

export interface FlowEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** The ports it is allowed on, in words. */
  readonly ports: readonly string[];
  /** Whether a policy on either side restricts it, rather than nothing selecting either pod. */
  readonly restricted: boolean;
}

export interface FlowGraph {
  readonly groups: readonly FlowGroup[];
  readonly edges: readonly FlowEdge[];
  /** Before the caps. */
  readonly total: { readonly groups: number; readonly edges: number };
}

/** The ports a connection to a pod is asked about: the one given, or each its containers declare. */
export const portsToAsk = (destination: PodEndpoint, port: PortQuery | undefined): readonly PortQuery[] => {
  if (port) return [port];

  const declared = new Map<string, PortQuery>();

  for (const { port: number, protocol } of destination.ports)
    declared.set(`${protocol}/${number}`, { protocol, port: number });

  return declared.size ? [...declared.values()] : [{ protocol: "TCP" }];
};

/** What a matrix cell shows: allowed on every port asked, on some of them, or on none. */
export type CellState = "all" | "some" | "none";

export interface Matrix {
  /** The pods, in the order of the rows and of the columns. */
  readonly pods: readonly string[];
  /** Row by row: from pods[row] to pods[column]. */
  readonly cells: readonly CellState[][];
}

export const computeMatrix = (
  set: PolicySet,
  pods: readonly PodEndpoint[],
  port: PortQuery | undefined,
  context: EvaluationContext,
): Matrix => {
  const shown = pods.slice(0, maxMatrixPods);

  return {
    pods: shown.map((pod) => `${pod.namespace}/${pod.name}`),
    cells: shown.map((source) =>
      shown.map((destination) => {
        const asked = portsToAsk(destination, port);
        const allowed = asked.filter(
          (query) => evaluateConnection(set, { source, destination, port: query }, context).allowed,
        ).length;

        return allowed === asked.length ? "all" : allowed ? "some" : "none";
      }),
    ),
  };
};

const labelsKey = (pod: PodEndpoint) =>
  `${Object.entries(pod.labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join(
      ",",
    )}|${pod.ports.map(({ name, port, protocol }) => `${name}:${port}/${protocol}`).join(",")}|${pod.serviceAccount ?? ""}|${pod.hostNetwork ? "host" : ""}`;

/** Groups pods that answer alike: one workload, the same labels, ports and service account. */
export const groupPods = (pods: readonly FlowPod[]) => {
  const groups = new Map<string, { namespace: string; workload: string; members: PodEndpoint[] }>();

  for (const { endpoint, workload } of pods) {
    const key = `${endpoint.namespace}\u0000${workload}\u0000${labelsKey(endpoint)}`;
    const group = groups.get(key);

    if (group) group.members.push(endpoint);
    else groups.set(key, { namespace: endpoint.namespace, workload, members: [endpoint] });
  }

  const seen = new Map<string, number>();

  return [...groups.values()].map((group) => {
    const base = `${group.namespace}/${group.workload}`;
    const count = (seen.get(base) ?? 0) + 1;

    seen.set(base, count);

    return { ...group, id: count === 1 ? base : `${base} (${count})` };
  });
};

export interface FlowOptions {
  readonly port?: PortQuery;
  /** Also draw the flows no policy restricts, which on a cluster without policies is every pair. */
  readonly unrestricted?: boolean;
}

export const computeFlows = (
  set: PolicySet,
  pods: readonly FlowPod[],
  options: FlowOptions,
  context: EvaluationContext,
): FlowGraph => {
  const all = groupPods(pods).sort(
    (left, right) => right.members.length - left.members.length || left.id.localeCompare(right.id),
  );
  const groups = all.slice(0, maxGraphGroups);
  const isolation = groups.map(({ members }) => {
    const selecting = policiesSelecting(set, members[0], context);
    const names = (direction: "ingress" | "egress") =>
      selecting[direction]
        .filter((policy) => policy.isolates[direction] && !policy.skipped)
        .map(({ ref }) => describePolicyRef(ref));

    return { ingress: names("ingress"), egress: names("egress") };
  });
  const edges: FlowEdge[] = [];

  groups.forEach((source, from) => {
    groups.forEach((destination, to) => {
      if (from === to) return;

      const restricted = isolation[from].egress.length > 0 || isolation[to].ingress.length > 0;

      if (!restricted && !options.unrestricted) return;

      const allowedPorts = portsToAsk(destination.members[0], options.port).filter(
        (port) =>
          evaluateConnection(set, { source: source.members[0], destination: destination.members[0], port }, context)
            .allowed,
      );

      if (allowedPorts.length) {
        edges.push({
          id: `${source.id}->${destination.id}`,
          from: source.id,
          to: destination.id,
          ports: allowedPorts.map((port) => (port.port === undefined ? "any port" : describePort(port))),
          restricted,
        });
      }
    });
  });

  return {
    groups: groups.map((group, index) => ({
      id: group.id,
      namespace: group.namespace,
      workload: group.workload,
      pods: group.members.length,
      sample: group.members[0].name ?? "",
      isolatedBy: isolation[index],
    })),
    edges: edges.sort((left, right) => Number(right.restricted) - Number(left.restricted)).slice(0, maxGraphEdges),
    total: { groups: all.length, edges: edges.length },
  };
};

/** The workload a pod belongs to, from its owner: a ReplicaSet's Deployment, or the owner itself. */
export const workloadOf = (pod: {
  metadata: { name: string; labels?: Record<string, string>; ownerReferences?: { kind: string; name: string }[] };
}) => {
  const owner = pod.metadata.ownerReferences?.[0];

  if (!owner) return pod.metadata.name;

  const hash = pod.metadata.labels?.["pod-template-hash"];

  if (owner.kind === "ReplicaSet" && hash && owner.name.endsWith(`-${hash}`)) {
    return owner.name.slice(0, -hash.length - 1);
  }

  return owner.name;
};
