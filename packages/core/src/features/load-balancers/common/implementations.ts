/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { LbContext } from "./context";
import type { K8sObject } from "./objects";

export type ImplementationId =
  | "metallb"
  | "cilium"
  | "kube-vip"
  | "k3s-servicelb"
  | "openelb"
  | "purelb"
  | "loxilb"
  | "aws-lbc"
  | "cloud";

export interface Implementation {
  readonly id: ImplementationId;
  readonly name: string;
}

const byGroup: readonly { id: ImplementationId; name: string; group: string; kind?: string }[] = [
  { id: "metallb", name: "MetalLB", group: "metallb.io", kind: "IPAddressPool" },
  { id: "cilium", name: "Cilium LB IPAM", group: "cilium.io", kind: "CiliumLoadBalancerIPPool" },
  { id: "openelb", name: "OpenELB", group: "network.kubesphere.io", kind: "Eip" },
  { id: "purelb", name: "PureLB", group: "purelb.io", kind: "ServiceGroup" },
  { id: "loxilb", name: "LoxiLB", group: "loxilb.io" },
  { id: "aws-lbc", name: "AWS Load Balancer Controller", group: "elbv2.k8s.aws", kind: "TargetGroupBinding" },
];

/** The providers whose cloud controller manager provisions load balancers, by the scheme of a node's providerID. */
const cloudSchemes = new Set([
  "aws",
  "gce",
  "azure",
  "openstack",
  "vsphere",
  "digitalocean",
  "linode",
  "hcloud",
  "oci",
  "ibm",
  "alicloud",
  "exoscale",
  "scaleway",
  "civo",
  "vultr",
]);

export const k3sServiceNameLabel = "svccontroller.k3s.cattle.io/svcname";
export const k3sServiceNamespaceLabel = "svccontroller.k3s.cattle.io/svcnamespace";

const isKubeVipPod = (pod: K8sObject) =>
  pod.metadata.name.startsWith("kube-vip") ||
  ((pod.spec?.containers ?? []) as { image?: string }[]).some(({ image }) => /(^|\/)kube-vip(:|@|$)/.test(image ?? ""));

const hasKubeVipAnnotation = (service: K8sObject) =>
  Object.keys(service.metadata.annotations ?? {}).some((key) => key.startsWith("kube-vip.io/"));

const memo = new WeakMap<object, readonly Implementation[]>();

/** The load-balancer implementations the cluster shows signs of: served kinds, pods, annotations, node providers. */
export const detectImplementations = (context: LbContext): readonly Implementation[] => {
  const key = context as object;
  const known = memo.get(key);

  if (known) return known;

  const found: Implementation[] = byGroup
    .filter(({ group, kind }) => context.served(group, kind))
    .map(({ id, name }) => ({ id, name }));

  if ((context.systemPods ?? []).some(isKubeVipPod) || (context.services ?? []).some(hasKubeVipAnnotation)) {
    found.push({ id: "kube-vip", name: "kube-vip" });
  }

  if ((context.systemPods ?? []).some((pod) => pod.metadata.labels?.[k3sServiceNameLabel])) {
    found.push({ id: "k3s-servicelb", name: "k3s ServiceLB" });
  }

  const scheme = (context.nodes ?? [])
    .map((node) => /^([a-z0-9-]+):\/\//.exec(String(node.spec?.providerID ?? ""))?.[1])
    .find((each) => each && cloudSchemes.has(each));

  if (context.cloud || scheme) {
    found.push({ id: "cloud", name: "the cloud's controller" });
  }

  memo.set(key, found);

  return found;
};

/** Who handles a `spec.loadBalancerClass`, when Freelens knows it. */
export const implementationOfClass = (lbClass: string): ImplementationId | undefined => {
  if (lbClass === "service.k8s.aws/nlb") return "aws-lbc";
  if (lbClass.startsWith("io.cilium/")) return "cilium";
  if (lbClass.startsWith("kube-vip.io/")) return "kube-vip";
  if (lbClass.startsWith("loxilb.io/")) return "loxilb";
  if (lbClass.startsWith("networking.gke.io/")) return "cloud";
  if (/metallb/i.test(lbClass)) return "metallb";

  return undefined;
};
