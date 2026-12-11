/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { blockContains } from "./addresses";
import {
  detectImplementations,
  implementationOfClass,
  k3sServiceNameLabel,
  k3sServiceNamespaceLabel,
} from "./implementations";
import { allocations, mayAutoAssign, metallbAnnotation, poolUsages, requestedAddresses } from "./metallb";
import { isLoadBalancerService, keyOf, statusAddresses } from "./objects";

import type { LbContext } from "./context";
import type { K8sObject } from "./objects";

const sharingKey = (service: K8sObject) => metallbAnnotation(service, "allow-shared-ip");

/** Why MetalLB gives a Service no address, from its pools and the addresses already held. */
const metallbReason = (service: K8sObject, context: LbContext): string | undefined => {
  const pools = context.metallbPools;
  const services = context.services;

  if (!pools || !services) return undefined;

  const named = metallbAnnotation(service, "address-pool");

  if (named && !pools.some((pool) => pool.metadata.name === named)) {
    return `It asks for the MetalLB address pool ${named}, which does not exist.`;
  }

  const usages = poolUsages(pools, services);
  const held = allocations(services);

  for (const address of requestedAddresses(service)) {
    if (!usages.some(({ blocks }) => blocks.some((block) => blockContains(block, address)))) {
      return `It asks for ${address}, which is in no MetalLB address pool.`;
    }

    const holders = (held.get(address) ?? []).filter(
      (other) => keyOf(other) !== keyOf(service) && (!sharingKey(other) || sharingKey(other) !== sharingKey(service)),
    );

    if (holders.length) {
      return `It asks for ${address}, which ${keyOf(holders[0])} holds, without the same metallb.io/allow-shared-ip key.`;
    }
  }

  if (requestedAddresses(service).length) return undefined;

  const candidates = usages.filter(({ pool }) => (named ? pool.metadata.name === named : mayAutoAssign(pool, service)));

  if (!candidates.length) {
    return `No MetalLB address pool assigns addresses on its own to the namespace ${service.metadata.namespace} (autoAssign, serviceAllocation).`;
  }

  const families = (service.spec?.ipFamilies as string[] | undefined) ?? [];
  const ofFamily = families.length
    ? candidates.filter(({ blocks }) => blocks.some((block) => families.includes(block.family === 4 ? "IPv4" : "IPv6")))
    : candidates;

  if (!ofFamily.length) {
    return `No MetalLB address pool it may use has ${families.join(" or ")} addresses.`;
  }

  if (ofFamily.every(({ free }) => free === 0)) {
    return `The MetalLB address pools it may use are full: ${ofFamily
      .map(({ pool, size }) => `${pool.metadata.name} (${size} of ${size} used)`)
      .join(", ")}.`;
  }

  return undefined;
};

const ciliumReason = (service: K8sObject) => {
  const failed = (
    (service.status?.conditions ?? []) as { type: string; status: string; reason?: string; message?: string }[]
  ).find(({ status }) => status === "False");

  return failed && `${failed.type}: ${[failed.reason, failed.message].filter(Boolean).join(": ")}`;
};

const k3sReason = (service: K8sObject, context: LbContext) => {
  const pods = (context.systemPods ?? []).filter(
    (pod) =>
      pod.metadata.labels?.[k3sServiceNameLabel] === service.metadata.name &&
      (pod.metadata.labels?.[k3sServiceNamespaceLabel] ?? service.metadata.namespace) === service.metadata.namespace,
  );
  const pending = pods.filter((pod) => pod.status?.phase === "Pending");

  if (!pods.length || pending.length < pods.length) return undefined;

  const unscheduled = ((pending[0].status?.conditions ?? []) as { type: string; message?: string }[]).find(
    ({ type }) => type === "PodScheduled",
  );

  return `The k3s ServiceLB pods cannot run on any node${unscheduled?.message ? `: ${unscheduled.message}` : " (the ports are taken)"}.`;
};

/**
 * Why a LoadBalancer Service has no address, as far as the cluster's objects tell; undefined when
 * they do not, and only the controller's events can.
 */
export const pendingReason = (service: K8sObject, context: LbContext): string | undefined => {
  const implementations = detectImplementations(context);
  const lbClass = service.spec?.loadBalancerClass as string | undefined;

  if (lbClass) {
    const handler = implementationOfClass(lbClass);

    if (!handler || !implementations.some(({ id }) => id === handler)) {
      return `Its loadBalancerClass is ${lbClass}, and Freelens finds no installed controller that handles it.`;
    }
  }

  const anyAssigned = (context.services ?? []).some(
    (other) => isLoadBalancerService(other) && statusAddresses(other.status?.loadBalancer?.ingress).length > 0,
  );

  if (!implementations.length && context.services && !anyAssigned) {
    return "Freelens finds no load-balancer implementation in the cluster (MetalLB, kube-vip, Cilium LB IPAM, k3s ServiceLB, a cloud controller), and no LoadBalancer Service has an address.";
  }

  const ids = new Set(implementations.map(({ id }) => id));

  return (
    (ids.has("metallb") ? metallbReason(service, context) : undefined) ??
    (ids.has("cilium") ? ciliumReason(service) : undefined) ??
    (ids.has("k3s-servicelb") ? k3sReason(service, context) : undefined)
  );
};
