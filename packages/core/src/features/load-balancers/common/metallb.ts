/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { blockContains, blockSize, parseBlock } from "./addresses";
import { isLoadBalancerService, keyOf, statusAddresses } from "./objects";

import type { AddressBlock } from "./addresses";
import type { K8sObject } from "./objects";

/** A MetalLB annotation, under its current prefix or the old one. */
export const metallbAnnotation = (object: K8sObject, name: string): string | undefined =>
  object.metadata.annotations?.[`metallb.io/${name}`] ?? object.metadata.annotations?.[`metallb.universe.tf/${name}`];

const splitList = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((each) => each.trim())
    .filter(Boolean);

/** The addresses a Service asks for: MetalLB's annotation, or the deprecated `spec.loadBalancerIP`. */
export const requestedAddresses = (service: K8sObject): string[] => {
  const annotated = splitList(metallbAnnotation(service, "loadBalancerIPs"));

  return annotated.length ? annotated : splitList(service.spec?.loadBalancerIP);
};

export interface PoolUsage {
  readonly pool: K8sObject;
  readonly blocks: readonly AddressBlock[];
  /** Usable addresses; capped, as an IPv6 pool may have more than a number holds. */
  readonly size: number;
  readonly used: number;
  readonly free: number;
  /** An IPv6 pool too large to ever be full. */
  readonly large: boolean;
}

const largeFrom = 65_536n;

/** Which LoadBalancer Services hold which address, from their status. */
export const allocations = (services: readonly K8sObject[]): Map<string, K8sObject[]> => {
  const held = new Map<string, K8sObject[]>();

  for (const service of services) {
    if (!isLoadBalancerService(service)) continue;

    for (const address of statusAddresses(service.status?.loadBalancer?.ingress)) {
      held.set(address, [...(held.get(address) ?? []), service]);
    }
  }

  return held;
};

const usageMemo = new WeakMap<readonly K8sObject[], WeakMap<readonly K8sObject[], PoolUsage[]>>();

/** How full each pool is: an address counts once, however many Services share it. */
export const poolUsages = (pools: readonly K8sObject[], services: readonly K8sObject[]): PoolUsage[] => {
  const byServices = usageMemo.get(pools) ?? new WeakMap<readonly K8sObject[], PoolUsage[]>();
  const known = byServices.get(services);

  if (known) return known;

  const held = [...allocations(services).keys()];
  const usages = pools.map((pool) => {
    const blocks = ((pool.spec?.addresses ?? []) as string[])
      .map(parseBlock)
      .filter((block): block is AddressBlock => Boolean(block));
    const total = blocks.reduce((sum, block) => sum + blockSize(block), 0n);
    const used = held.filter((address) => blocks.some((block) => blockContains(block, address))).length;
    const large = total >= largeFrom;
    const size = large ? Number.MAX_SAFE_INTEGER : Number(total);

    return { pool, blocks, size, used, free: large ? Number.MAX_SAFE_INTEGER : Math.max(0, size - used), large };
  });

  byServices.set(services, usages);
  usageMemo.set(pools, byServices);

  return usages;
};

/**
 * Whether a pool may give a Service an address on its own: `autoAssign` is on, and the pool's
 * `serviceAllocation.namespaces`, when it has any, include the Service's. Selectors of namespaces and
 * Services need labels the analysis may not have, so a pool with them counts as possible.
 */
export const mayAutoAssign = (pool: K8sObject, service: K8sObject) => {
  if (pool.spec?.autoAssign === false) return false;

  const namespaces = pool.spec?.serviceAllocation?.namespaces as string[] | undefined;
  const selectors = [
    ...((pool.spec?.serviceAllocation?.namespaceSelectors as unknown[] | undefined) ?? []),
    ...((pool.spec?.serviceAllocation?.serviceSelectors as unknown[] | undefined) ?? []),
  ];

  if (!namespaces?.length || selectors.length) return true;

  return namespaces.includes(service.metadata.namespace ?? "");
};

/** The pool a Service got its address from, as MetalLB annotates it. */
export const allocatedPool = (service: K8sObject) => metallbAnnotation(service, "ip-allocated-from-pool");

/**
 * The node that announces a Service in layer 2, from its ServiceL2Status. The label `metallb.io/node`
 * is read first: `status.node` has been seen naming a node that is not the announcer, or that does
 * not exist. A node that is not in the cluster is never the answer.
 */
export const l2Announcer = (
  service: K8sObject,
  statuses: readonly K8sObject[],
  nodes: readonly K8sObject[] | undefined,
): string | undefined => {
  const exists = (name: string | undefined): name is string =>
    Boolean(name) && (!nodes || nodes.some((node) => node.metadata.name === name));

  for (const status of statuses) {
    const labels = status.metadata.labels ?? {};
    const name = labels["metallb.io/service-name"] ?? status.status?.serviceName;
    const namespace = labels["metallb.io/service-namespace"] ?? status.status?.serviceNamespace;

    if (name !== service.metadata.name || namespace !== service.metadata.namespace) continue;

    const labelled = labels["metallb.io/node"];

    if (exists(labelled)) return labelled;
    if (exists(status.status?.node)) return status.status.node;
  }

  return undefined;
};

export const describeService = (service: K8sObject) => keyOf(service);
