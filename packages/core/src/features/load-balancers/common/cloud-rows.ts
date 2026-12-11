/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { plural } from "./objects";
import { meaningOf, meaningOfLbState } from "./reasons";

import type { CloudLbState, CloudTarget, CloudTargetState } from "./cloud";
import type { LbEndpoint } from "./endpoints";
import type { K8sObject, LbLine, LbRow, LbStatus } from "./objects";

/** The most unhealthy targets listed in one report; the rest are counted. */
export const maxTargetsListed = 20;

/** An issue the verdict may name: the most severe wins, then the lowest rank. */
export interface LbIssue {
  readonly status: LbStatus;
  readonly text: string;
  readonly rank: number;
}

export interface CloudSummary {
  readonly healthy: number;
  /** Unhealthy, not counting the targets the Local policy explains. */
  readonly unhealthy: number;
  /** Registered targets: neither unused nor unavailable. */
  readonly registered: number;
  /** A target group or backend with registered targets and not one healthy. */
  readonly zeroHealthy: boolean;
  readonly lbStates: readonly string[];
}

export interface TargetSurroundings {
  readonly endpoints?: readonly LbEndpoint[];
  readonly nodes?: readonly K8sObject[];
  /** With `externalTrafficPolicy: Local`, the nodes that have a ready local endpoint. */
  readonly localReadyNodes?: ReadonlySet<string>;
  /** The Service's ports, to compare with the load balancer's listeners. */
  readonly servicePorts?: readonly number[];
}

/** What the cloud says, scrubbed of what never leaves the cluster frame: instance ids and ARNs. */
const scrub = (text: string) =>
  text.replace(/arn:[a-z0-9-]+:[^\s,;)]+/gi, "an ARN").replace(/\bi-[0-9a-f]{8,17}\b/g, "an instance");

interface Named {
  readonly text: string;
  /** The node, for an instance target or a pod's node. */
  readonly node?: string;
  readonly isNode: boolean;
}

const nameOf = (target: CloudTarget, around: TargetSurroundings): Named | undefined => {
  const nodes = around.nodes ?? [];

  if (target.instanceName) {
    return nodes.some((node) => node.metadata.name === target.instanceName) || !nodes.length
      ? { text: `node ${target.instanceName}`, node: target.instanceName, isNode: true }
      : undefined;
  }

  if (/^i-[0-9a-f]{8,17}$/.test(target.id)) {
    const node = nodes.find((each) => String(each.spec?.providerID ?? "").endsWith(`/${target.id}`));

    return node && { text: `node ${node.metadata.name}`, node: node.metadata.name, isNode: true };
  }

  const ip = target.ip ?? target.id;
  const endpoint = around.endpoints?.find((each) => each.address === ip);

  if (endpoint?.pod) {
    return {
      text: `pod ${endpoint.pod}${endpoint.node ? ` (node ${endpoint.node})` : ""}`,
      node: endpoint.node,
      isNode: false,
    };
  }

  const node = nodes.find((each) =>
    ((each.status?.addresses ?? []) as { address?: string }[]).some(({ address }) => address === ip),
  );

  return node && { text: `node ${node.metadata.name}`, node: node.metadata.name, isNode: true };
};

const lbStateStatus = (state: string | undefined): LbStatus =>
  state === "failed" ? "error" : state === "active_impaired" ? "warning" : state === "provisioning" ? "unknown" : "ok";

const stateWords: Record<CloudTargetState, string> = {
  healthy: "healthy",
  unhealthy: "unhealthy",
  initial: "starting",
  draining: "draining",
  unused: "unused",
  unavailable: "not checked",
  unknown: "unknown",
};

/** The rows of the cloud part, and what the verdict may say about it. */
export const cloudRows = (
  cloud: CloudLbState | undefined,
  around: TargetSurroundings,
): { rows: LbRow[]; issues: LbIssue[]; summary?: CloudSummary } => {
  if (!cloud || cloud.state === "none") return { rows: [], issues: [] };

  if (cloud.state === "unavailable") {
    return { rows: [{ label: "Cloud", status: "unknown", text: cloud.unavailable.message }], issues: [] };
  }

  const { result } = cloud;
  const rows: LbRow[] = [];
  const issues: LbIssue[] = [];
  let healthy = 0;
  let unhealthy = 0;
  let registered = 0;
  let zeroHealthy = false;
  let listed = 0;
  let unnamed = 0;

  for (const lb of result.loadBalancers) {
    const status = lbStateStatus(lb.state);
    const meaning = meaningOfLbState(lb.state);
    const listenerPorts = (lb.listeners ?? []).map((listener) => Number(/(\d+)$/.exec(listener)?.[1]));
    const missing = around.servicePorts?.filter((port) => lb.listeners?.length && !listenerPorts.includes(port)) ?? [];

    rows.push({
      label: "Cloud",
      status,
      text: `${lb.type} ${lb.name}${lb.scheme ? `, ${lb.scheme}` : ""}: ${lb.state ?? "state not known"}${meaning ? ` (${meaning})` : ""}${lb.stateReason ? `: ${scrub(lb.stateReason)}` : ""}`,
      lines: [
        ...(lb.listeners?.length ? [{ text: `Listeners: ${lb.listeners.join(", ")}` }] : []),
        ...missing.map((port) => ({ status: "warning" as const, text: `The Service's port ${port} has no listener.` })),
      ],
    });

    if (status === "error" || status === "warning") {
      issues.push({ status, text: `Load balancer ${lb.state}`, rank: 1 });
    }
  }

  for (const group of result.groups) {
    const counts = new Map<string, number>();
    const lines: LbLine[] = [];
    let groupHealthy = 0;
    let groupRegistered = 0;

    for (const target of group.targets) {
      const named = nameOf(target, around);
      const expected =
        target.state === "unhealthy" &&
        around.localReadyNodes !== undefined &&
        named?.isNode === true &&
        named.node !== undefined &&
        !around.localReadyNodes.has(named.node);
      const word = expected ? "expected unhealthy" : stateWords[target.state];

      counts.set(word, (counts.get(word) ?? 0) + 1);

      if (target.state !== "unused" && target.state !== "unavailable") groupRegistered += 1;
      if (target.state === "healthy") groupHealthy += 1;
      if (target.state === "unhealthy" && !expected) unhealthy += 1;
      if (!named) unnamed += 1;

      if (target.state !== "healthy" && listed < maxTargetsListed && named) {
        listed += 1;

        const meaning = meaningOf(target.reason);

        lines.push({
          status: expected
            ? "unknown"
            : target.state === "unhealthy"
              ? "error"
              : target.state === "draining" || target.state === "initial"
                ? "unknown"
                : "warning",
          text: expected
            ? `${named.text}: unhealthy, as expected: no ready endpoint on this node, and the Local policy keeps traffic on the node`
            : `${named.text}: ${stateWords[target.state]}${target.reason ? ` (${target.reason}${meaning ? `: ${meaning}` : ""})` : ""}${target.description && !meaning ? `: ${scrub(target.description)}` : ""}`,
        });
      }
    }

    healthy += groupHealthy;
    registered += groupRegistered;

    const noneHealthy =
      groupRegistered > 0 && groupHealthy === 0 && !group.targets.every(({ state }) => state === "initial");

    if (noneHealthy) zeroHealthy = true;

    const text = group.targets.length
      ? [...counts].map(([word, count]) => `${count} ${word}`).join(", ")
      : "no targets registered";

    rows.push({
      label: group.label,
      status:
        noneHealthy || !group.targets.length
          ? "error"
          : [...counts.keys()].some((word) => word === "unhealthy")
            ? "warning"
            : "ok",
      text: `${text}${group.more ? `, and ${group.more} more not listed` : ""}${group.healthCheck ? ` · health check ${group.healthCheck}` : ""}`,
      lines,
    });

    if (!group.targets.length) zeroHealthy = true;
  }

  if (unnamed) {
    rows.push({
      label: "Cloud",
      status: "unknown",
      text: `${plural(unnamed, "target")} ${unnamed === 1 ? "is" : "are"} not a pod or a node Freelens knows of this cluster.`,
    });
  }

  for (const note of result.notes) rows.push({ label: "Cloud", status: "unknown", text: note });

  if (zeroHealthy) {
    issues.push({ status: "error", text: `Unhealthy: 0 of ${plural(registered, "target")} healthy`, rank: 0 });
  } else if (unhealthy) {
    issues.push({
      status: "warning",
      text: `Degraded: ${unhealthy} of ${plural(registered, "target")} unhealthy`,
      rank: 2,
    });
  }

  return {
    rows,
    issues,
    summary: {
      healthy,
      unhealthy,
      registered,
      zeroHealthy,
      lbStates: result.loadBalancers.map(({ state }) => state ?? ""),
    },
  };
};
