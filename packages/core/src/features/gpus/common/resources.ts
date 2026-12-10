/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** Who makes an accelerator, as its device plugin's resource names it. */
export type GpuVendor = "nvidia" | "amd" | "neuron" | "intel" | "gaudi";

export const gpuVendorNames: Record<GpuVendor, string> = {
  nvidia: "NVIDIA",
  amd: "AMD",
  neuron: "AWS Neuron",
  intel: "Intel",
  gaudi: "Intel Gaudi",
};

export interface GpuResourceName {
  readonly vendor: GpuVendor;
  /** A MIG instance of an NVIDIA GPU, such as `nvidia.com/mig-1g.10gb`, rather than a whole device. */
  readonly mig: boolean;
  /** Whether a unit of it is a device, so that it counts towards the GPUs of a node. */
  readonly device: boolean;
}

const resourcePatterns: readonly (readonly [RegExp, GpuResourceName])[] = [
  // `nvidia.com/gpu.shared` is what time-slicing advertises when it renames the resource.
  [/^nvidia\.com\/gpu(\.[\w-]+)?$/, { vendor: "nvidia", mig: false, device: true }],
  [/^nvidia\.com\/mig-[\w.-]+$/, { vendor: "nvidia", mig: true, device: true }],
  [/^amd\.com\/gpu$/, { vendor: "amd", mig: false, device: true }],
  [/^aws\.amazon\.com\/neuron(device)?$/, { vendor: "neuron", mig: false, device: true }],
  [/^aws\.amazon\.com\/neuroncore$/, { vendor: "neuron", mig: false, device: false }],
  [/^gpu\.intel\.com\/(i915|xe)$/, { vendor: "intel", mig: false, device: true }],
  // Memory, millicores and monitoring shares of Intel GPUs are not devices, but still mark a GPU node.
  [/^gpu\.intel\.com\/[\w.-]+$/, { vendor: "intel", mig: false, device: false }],
  [/^habana\.ai\/gaudi\d*$/, { vendor: "gaudi", mig: false, device: true }],
];

/** What a resource name says about accelerators; undefined for anything else, such as `cpu`. */
export const gpuResourceOf = (name: string): GpuResourceName | undefined => {
  // Every GPU resource has a domain: one test spares the patterns for cpu, memory, pods and the rest.
  if (!name.includes("/")) return undefined;

  return resourcePatterns.find(([pattern]) => pattern.test(name))?.[1];
};

export const isGpuResource = (name: string): boolean => gpuResourceOf(name) !== undefined;

export interface GpuNodeResource {
  readonly name: string;
  readonly vendor: GpuVendor;
  readonly mig: boolean;
  readonly device: boolean;
  readonly capacity: number;
  readonly allocatable: number;
}

export interface GpuNode {
  readonly name: string;
  readonly uid: string;
  readonly vendors: readonly GpuVendor[];
  readonly resources: readonly GpuNodeResource[];
  /** Devices advertised, MIG instances counted apart. */
  readonly gpus: number;
  readonly migInstances: number;
  /** Devices the device plugin did not report healthy: capacity less allocatable. */
  readonly unhealthy: number;
  /** The model, from the labels that GPU feature discovery and the clouds put on the node. */
  readonly model?: string;
  readonly ready: boolean;
  readonly readySince?: string;
}

/** The node labels that name the accelerator's model, most specific first. */
const modelLabels = [
  "nvidia.com/gpu.product",
  "amd.com/gpu.product-name",
  "cloud.google.com/gke-accelerator",
  "k8s.amazonaws.com/accelerator",
  "kubernetes.azure.com/accelerator",
  "node.kubernetes.io/instance-type",
];

/** Kubernetes quantities of devices are whole numbers, but a suffixed one is read rather than dropped. */
const quantity = (value: unknown): number => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return 0;

  const match = /^(\d+(?:\.\d+)?)(k|M|G)?$/.exec(value.trim());

  if (!match) return 0;

  const factor = { k: 1e3, M: 1e6, G: 1e9 }[match[2] as "k" | "M" | "G"] ?? 1;

  return Number(match[1]) * factor;
};

interface RawNode {
  readonly metadata: { readonly name: string; readonly uid?: string; readonly labels?: Record<string, string> };
  readonly status?: {
    readonly capacity?: Record<string, unknown>;
    readonly allocatable?: Record<string, unknown>;
    readonly conditions?: readonly { readonly type: string; readonly status: string; lastTransitionTime?: string }[];
  };
}

/** The GPUs of a node, from its capacity; undefined for a node without any. */
export const gpuNodeOf = (node: RawNode): GpuNode | undefined => {
  const capacity = node.status?.capacity;

  if (!capacity) return undefined;

  let resources: GpuNodeResource[] | undefined;

  for (const name in capacity) {
    const kind = gpuResourceOf(name);

    if (kind) {
      (resources ??= []).push({
        name,
        ...kind,
        capacity: quantity(capacity[name]),
        allocatable: quantity(node.status?.allocatable?.[name] ?? capacity[name]),
      });
    }
  }

  if (!resources) return undefined;

  const devices = resources.filter(({ device }) => device);
  const labels = node.metadata.labels ?? {};
  const model = modelLabels.map((label) => labels[label]).find(Boolean);
  const ready = node.status?.conditions?.find(({ type }) => type === "Ready");

  return {
    name: node.metadata.name,
    uid: node.metadata.uid ?? node.metadata.name,
    vendors: [...new Set(resources.map(({ vendor }) => vendor))],
    resources,
    gpus: devices.filter(({ mig }) => !mig).reduce((sum, { capacity: count }) => sum + count, 0),
    migInstances: devices.filter(({ mig }) => mig).reduce((sum, { capacity: count }) => sum + count, 0),
    unhealthy: devices.reduce((sum, each) => sum + Math.max(0, each.capacity - each.allocatable), 0),
    ...(model ? { model: model.replace(/-/g, " ") } : {}),
    ready: ready?.status === "True",
    ...(ready?.lastTransitionTime ? { readySince: ready.lastTransitionTime } : {}),
  };
};

interface RawContainer {
  readonly resources?: { readonly limits?: Record<string, unknown>; readonly requests?: Record<string, unknown> };
}

interface RawPod {
  readonly spec?: { readonly containers?: readonly RawContainer[]; readonly initContainers?: readonly RawContainer[] };
}

/**
 * The GPU resources a pod asks for, by name. An extended resource must be in the limits, and its
 * request is the limit; the init containers run one at a time, so they count by their largest.
 */
export const podGpuRequests = (pod: RawPod): ReadonlyMap<string, number> | undefined => {
  let requests: Map<string, number> | undefined;

  const add = (containers: readonly RawContainer[] | undefined, combine: (left: number, right: number) => number) => {
    for (const container of containers ?? []) {
      const asked = container.resources?.limits ?? container.resources?.requests;

      for (const name in asked) {
        if (isGpuResource(name)) {
          const count = quantity(asked[name]);

          if (count > 0) {
            requests ??= new Map();
            requests.set(name, combine(requests.get(name) ?? 0, count));
          }
        }
      }
    }
  };

  add(pod.spec?.containers, (left, right) => left + right);
  add(pod.spec?.initContainers, Math.max);

  return requests;
};

/** How many devices of the requests, MIG instances included: what the pod holds. */
export const deviceCount = (requests: ReadonlyMap<string, number> | undefined): number =>
  [...(requests ?? [])].reduce((sum, [name, count]) => sum + (gpuResourceOf(name)?.device ? count : 0), 0);

/** "2 × nvidia.com/gpu", for a person. */
export const requestsText = (requests: ReadonlyMap<string, number> | undefined): string =>
  [...(requests ?? [])].map(([name, count]) => `${count} × ${name}`).join(", ");
