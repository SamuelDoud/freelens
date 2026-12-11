/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { GraphStatus } from "../../traffic-map/common/conditions";

/** An object as the API gives it: the analysis reads fields, never the methods of a kind's class. */
export interface K8sObject {
  readonly kind?: string;
  readonly apiVersion?: string;
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
    readonly uid?: string;
    readonly generation?: number;
    readonly creationTimestamp?: string;
    readonly deletionTimestamp?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly annotations?: Readonly<Record<string, string>>;
  };
  readonly spec?: any;
  readonly status?: any;
}

export type LbStatus = GraphStatus;

export type LbObjectKind = "Service" | "Ingress" | "Gateway";

/** One line of the "Load balancer" section, the AI tool's text and the checks' messages. */
export interface LbRow {
  readonly label: string;
  readonly status?: LbStatus;
  readonly text: string;
  /** More lines under it, such as each unhealthy target. */
  readonly lines?: readonly LbLine[];
}

export interface LbLine {
  readonly status?: LbStatus;
  readonly text: string;
}

export interface LbVerdict {
  readonly status: LbStatus;
  readonly text: string;
}

export interface ObjectKey {
  readonly kind: LbObjectKind;
  readonly namespace: string;
  readonly name: string;
}

export const keyOf = (object: K8sObject) => `${object.metadata.namespace ?? ""}/${object.metadata.name}`;

export const ageMs = (timestamp: string | undefined, now: number) => {
  const time = timestamp ? Date.parse(timestamp) : Number.NaN;

  return Number.isNaN(time) ? 0 : Math.max(0, now - time);
};

export const formatDuration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);

  if (minutes < 1) return "less than a minute";
  if (minutes < 120) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;

  return `${Math.floor(minutes / (24 * 60))} days`;
};

const order: Record<LbStatus, number> = { ok: 0, unknown: 1, warning: 2, error: 3 };

export const worse = (left: LbStatus, right: LbStatus): LbStatus => (order[right] > order[left] ? right : left);

export const worstOf = (statuses: Iterable<LbStatus | undefined>): LbStatus => {
  let worst: LbStatus = "ok";

  for (const status of statuses) if (status) worst = worse(worst, status);

  return worst;
};

/** The addresses a load balancer's status gives: IPs and host names. */
export const statusAddresses = (ingress: readonly { ip?: string; hostname?: string }[] | undefined): string[] =>
  (ingress ?? []).flatMap(({ ip, hostname }) => [ip, hostname]).filter((value): value is string => Boolean(value));

export const isLoadBalancerService = (service: K8sObject) => service.spec?.type === "LoadBalancer";

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
