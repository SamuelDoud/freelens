/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** An add-on that is commonly installed in a cluster and has to support the Kubernetes version it runs on. */
export interface AddonKind {
  readonly id: string;
  readonly name: string;
  /** Where its maintainers state which Kubernetes versions each release supports. Freelens keeps no matrix of its own. */
  readonly compatibilityDocs: string;
  /** Whether a container image, as repository path and workload name, belongs to it. */
  readonly matches: (repository: string, workloadName: string) => boolean;
}

const lastSegment = (repository: string) => repository.slice(repository.lastIndexOf("/") + 1);

const csiSidecars = /^(csi-(provisioner|attacher|resizer|snapshotter|node-driver-registrar)|livenessprobe)$/;

export const addonKinds: readonly AddonKind[] = [
  {
    id: "coredns",
    name: "CoreDNS",
    compatibilityDocs: "https://github.com/coredns/deployment/blob/master/kubernetes/CoreDNS-k8s_version.md",
    matches: (repository) => lastSegment(repository) === "coredns",
  },
  {
    id: "kube-proxy",
    name: "kube-proxy",
    compatibilityDocs: "https://kubernetes.io/releases/version-skew-policy/#kube-proxy",
    matches: (repository) => lastSegment(repository) === "kube-proxy",
  },
  {
    id: "calico",
    name: "Calico",
    compatibilityDocs: "https://docs.tigera.io/calico/latest/getting-started/kubernetes/requirements",
    matches: (repository) => repository.includes("calico/"),
  },
  {
    id: "cilium",
    name: "Cilium",
    compatibilityDocs: "https://docs.cilium.io/en/stable/network/kubernetes/compatibility/",
    matches: (repository) => lastSegment(repository) === "cilium" || repository.includes("cilium/cilium"),
  },
  {
    id: "flannel",
    name: "Flannel",
    compatibilityDocs: "https://github.com/flannel-io/flannel/releases",
    matches: (repository) => lastSegment(repository) === "flannel",
  },
  {
    id: "weave",
    name: "Weave Net",
    compatibilityDocs: "https://github.com/weaveworks/weave/releases",
    matches: (repository) => lastSegment(repository) === "weave-kube",
  },
  {
    id: "ingress-nginx",
    name: "ingress-nginx",
    compatibilityDocs: "https://github.com/kubernetes/ingress-nginx#supported-versions-table",
    matches: (repository) =>
      repository.endsWith("ingress-nginx/controller") || lastSegment(repository) === "nginx-ingress-controller",
  },
  {
    id: "cert-manager",
    name: "cert-manager",
    compatibilityDocs: "https://cert-manager.io/docs/releases/#supported-releases",
    matches: (repository) => lastSegment(repository) === "cert-manager-controller",
  },
  {
    id: "metrics-server",
    name: "metrics-server",
    compatibilityDocs: "https://github.com/kubernetes-sigs/metrics-server#compatibility-matrix",
    matches: (repository) => lastSegment(repository) === "metrics-server",
  },
  {
    id: "csi-driver",
    name: "CSI driver",
    compatibilityDocs: "https://kubernetes-csi.github.io/docs/drivers.html",
    matches: (repository) => {
      const name = lastSegment(repository);

      return name.includes("csi") && !csiSidecars.test(name);
    },
  },
];

/** The repository path and tag of an image reference; the tag is undefined for one pinned by digest alone. */
export const splitImage = (image: string): { repository: string; tag?: string } => {
  const withoutDigest = image.split("@")[0];
  const lastSlash = withoutDigest.lastIndexOf("/");
  const colon = withoutDigest.indexOf(":", lastSlash + 1);

  return colon === -1
    ? { repository: withoutDigest }
    : { repository: withoutDigest.slice(0, colon), tag: withoutDigest.slice(colon + 1) };
};
