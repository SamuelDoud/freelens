/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { K8sObject } from "./objects";

export interface FailingGate {
  readonly type: string;
  readonly reason?: string;
  readonly message?: string;
  /** When the condition last changed: a gate still in its first checks is not yet a failure. */
  readonly since?: string;
}

/** One endpoint behind a load balancer: a pod's address, where it runs, and whether it takes traffic. */
export interface LbEndpoint {
  readonly address?: string;
  readonly ready: boolean;
  readonly terminating: boolean;
  readonly node?: string;
  readonly pod?: string;
  /** The load balancer's readiness gates this pod fails (AWS Load Balancer Controller, GKE NEG). */
  readonly failingGates?: readonly FailingGate[];
}

const lbGate = (type: string) =>
  type.startsWith("target-health.elbv2.k8s.aws/") ||
  type.startsWith("target-health.alb.ingress.k8s.aws/") ||
  type === "cloud.google.com/load-balancer-neg-ready";

export const hasLbGates = (pod: K8sObject) =>
  ((pod.spec?.readinessGates ?? []) as { conditionType?: string }[]).some(({ conditionType }) =>
    lbGate(conditionType ?? ""),
  );

/** The load balancer's readiness gates a pod fails: the cloud marks it unhealthy, and says why in the condition. */
export const failingGatesOf = (pod: K8sObject): FailingGate[] => {
  const gates = ((pod.spec?.readinessGates ?? []) as { conditionType?: string }[])
    .map(({ conditionType }) => conditionType ?? "")
    .filter(lbGate);

  if (!gates.length) return [];

  const conditions = (pod.status?.conditions ?? []) as {
    type: string;
    status: string;
    reason?: string;
    message?: string;
    lastTransitionTime?: string;
  }[];

  return gates.flatMap((type) => {
    const condition = conditions.find((each) => each.type === type);

    return condition?.status === "True"
      ? []
      : [
          {
            type,
            ...(condition?.reason ? { reason: condition.reason } : {}),
            ...(condition?.message ? { message: condition.message } : {}),
            ...(condition?.lastTransitionTime ? { since: condition.lastTransitionTime } : {}),
          },
        ];
  });
};

const isReady = (pod: K8sObject) =>
  ((pod.status?.conditions ?? []) as { type: string; status: string }[]).some(
    ({ type, status }) => type === "Ready" && status === "True",
  );

/** The endpoints of a Service, worked out from the pods it selects as the endpoints controller would. */
export const endpointsFromPods = (pods: readonly K8sObject[]): LbEndpoint[] =>
  pods
    .filter((pod) => pod.status?.phase !== "Succeeded" && pod.status?.phase !== "Failed" && pod.spec?.nodeName)
    .map((pod) => {
      const gates = failingGatesOf(pod);

      return {
        ...(pod.status?.podIP ? { address: String(pod.status.podIP) } : {}),
        ready: isReady(pod) && !pod.metadata.deletionTimestamp,
        terminating: Boolean(pod.metadata.deletionTimestamp),
        node: String(pod.spec.nodeName),
        pod: pod.metadata.name,
        ...(gates.length ? { failingGates: gates } : {}),
      };
    });

/** The endpoints of a Service's EndpointSlices, once per address. */
export const endpointsFromSlices = (slices: readonly K8sObject[]): LbEndpoint[] => {
  const seen = new Map<string, LbEndpoint>();

  for (const slice of slices) {
    for (const endpoint of ((slice as { endpoints?: any[] }).endpoints ?? []) as any[]) {
      const address = String(endpoint.addresses?.[0] ?? "");

      if (!address || seen.has(address)) continue;

      seen.set(address, {
        address,
        // An endpoint whose readiness is not known counts as ready, as the specification asks.
        ready: endpoint.conditions?.ready !== false,
        terminating: endpoint.conditions?.terminating === true,
        ...(endpoint.nodeName ? { node: String(endpoint.nodeName) } : {}),
        ...(endpoint.targetRef?.kind === "Pod" ? { pod: String(endpoint.targetRef.name) } : {}),
      });
    }
  }

  return [...seen.values()];
};
