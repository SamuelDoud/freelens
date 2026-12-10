/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { exporterOfVendor, gpuExporters } from "./exporters";
import { deviceCount, gpuNodeOf, podGpuRequests } from "./resources";

import type { GpuExporterDefinition } from "./exporters";
import type { GpuPodRef, GpuReading } from "./readings";
import type { GpuNode } from "./resources";
import type { GpuExporterTarget } from "./view";

interface RawObject {
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
    readonly uid?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly creationTimestamp?: string;
  };
  readonly spec?: any;
  readonly status?: any;
}

/** A pod that holds GPUs, or waits for them. */
export interface GpuPod {
  readonly pod: RawObject;
  readonly namespace: string;
  readonly name: string;
  readonly node?: string;
  readonly phase?: string;
  readonly requests: ReadonlyMap<string, number>;
  readonly devices: number;
}

/** Everything of the cluster's objects that the GPU views and checks need, from one pass over the pods. */
export interface GpuIndex {
  readonly nodes: ReadonlyMap<string, GpuNode>;
  /** Running or starting pods that hold GPUs, by node. */
  readonly podsByNode: ReadonlyMap<string, readonly GpuPod[]>;
  /** Pods that ask for GPUs and are not on a node yet. */
  readonly pending: readonly GpuPod[];
  /** The exporter pod that runs on each GPU node, by node; only Running ones. */
  readonly exporters: ReadonlyMap<string, GpuExporterTarget>;
  /** The node of each exporter pod, by the pod's name: some exporters label their series with it. */
  readonly nodeOfExporterPod: ReadonlyMap<string, string>;
}

export const emptyGpuIndex: GpuIndex = {
  nodes: new Map(),
  podsByNode: new Map(),
  pending: [],
  exporters: new Map(),
  nodeOfExporterPod: new Map(),
};

const nodeCache = new WeakMap<readonly unknown[], ReadonlyMap<string, GpuNode>>();

/** The GPU nodes of a list of nodes, kept for as long as the list. */
export const gpuNodesOf = (nodes: readonly object[]): ReadonlyMap<string, GpuNode> => {
  let found = nodeCache.get(nodes);

  if (!found) {
    const map = new Map<string, GpuNode>();

    for (const node of nodes as readonly RawObject[]) {
      const gpuNode = gpuNodeOf(node);

      if (gpuNode) map.set(gpuNode.name, gpuNode);
    }

    found = map;
    nodeCache.set(nodes, found);
  }

  return found;
};

/** Whether the labels pass a selector of `key=value` terms. */
const matchesSelector = (labels: Readonly<Record<string, string>> | undefined, selector: string) =>
  selector.split(",").every((term) => {
    const [key, value] = term.split("=");

    return labels?.[key.trim()] === value?.trim();
  });

export const exporterOfPod = (pod: RawObject): GpuExporterDefinition | undefined =>
  gpuExporters.find((exporter) =>
    exporter.selectors.some((selector) => matchesSelector(pod.metadata.labels, selector)),
  );

const portOf = (pod: RawObject, exporter: GpuExporterDefinition): number => {
  for (const container of (pod.spec?.containers ?? []) as { ports?: { name?: string; containerPort?: number }[] }[]) {
    for (const port of container.ports ?? []) {
      if (port.name && exporter.portNames.includes(port.name) && port.containerPort) return port.containerPort;
    }
  }

  return exporter.defaultPort;
};

const indexCache = new WeakMap<ReadonlyMap<string, GpuNode>, WeakMap<readonly unknown[], GpuIndex>>();

/**
 * One pass over the pods, testing the cheap things first: a pod on no GPU node that is not Pending
 * costs a set lookup and a string compare. On a cluster without GPU nodes nothing is looked at.
 */
export const gpuIndexOf = (gpuNodes: ReadonlyMap<string, GpuNode>, pods: readonly object[]): GpuIndex => {
  if (gpuNodes.size === 0) return emptyGpuIndex;

  let byPods = indexCache.get(gpuNodes);
  const known = byPods?.get(pods);

  if (known) return known;

  const podsByNode = new Map<string, GpuPod[]>();
  const pending: GpuPod[] = [];
  const exporters = new Map<string, GpuExporterTarget>();
  const nodeOfExporterPod = new Map<string, string>();

  for (const pod of pods as readonly RawObject[]) {
    const node: string | undefined = pod.spec?.nodeName || undefined;
    const phase: string | undefined = pod.status?.phase;
    const onGpuNode = node !== undefined && gpuNodes.has(node);

    if (onGpuNode && phase === "Running") {
      const exporter = exporterOfPod(pod);

      if (exporter && gpuNodes.get(node)!.vendors.includes(exporter.vendor)) {
        exporters.set(node, {
          exporter: exporter.id,
          node,
          namespace: pod.metadata.namespace ?? "",
          pod: pod.metadata.name,
          port: portOf(pod, exporter),
        });
        nodeOfExporterPod.set(pod.metadata.name, node);

        continue;
      }
    }

    if (!onGpuNode && !(phase === "Pending" && !node)) continue;
    if (phase === "Succeeded" || phase === "Failed") continue;

    const requests = podGpuRequests(pod);

    if (!requests) continue;

    const entry: GpuPod = {
      pod,
      namespace: pod.metadata.namespace ?? "",
      name: pod.metadata.name,
      ...(node ? { node } : {}),
      ...(phase ? { phase } : {}),
      requests,
      devices: deviceCount(requests),
    };

    if (node) {
      const list = podsByNode.get(node);

      if (list) list.push(entry);
      else podsByNode.set(node, [entry]);
    } else {
      pending.push(entry);
    }
  }

  const index: GpuIndex = { nodes: gpuNodes, podsByNode, pending, exporters, nodeOfExporterPod };

  if (!byPods) {
    byPods = new WeakMap();
    indexCache.set(gpuNodes, byPods);
  }

  byPods.set(pods, index);

  return index;
};

/** The node a reading is about: a node's name, or the name of the exporter pod some exporters label with. */
export const nodeOfReading = (index: GpuIndex, reading: { readonly node?: string }): string | undefined => {
  if (!reading.node) return undefined;
  if (index.nodes.has(reading.node)) return reading.node;

  return index.nodeOfExporterPod.get(reading.node);
};

/**
 * The pods a reading names that the cluster confirms: a pod that asks for GPUs on that node. A
 * pipeline between the exporter and Prometheus can stamp any pod on a series (an OpenTelemetry
 * collector stamps its own), and such a label is not believed.
 */
export const confirmedPods = (index: GpuIndex, node: string | undefined, pods: readonly GpuPodRef[]): GpuPod[] => {
  if (!node) return [];

  const onNode = index.podsByNode.get(node) ?? [];

  return pods.flatMap((ref) => onNode.filter((pod) => pod.name === ref.name && pod.namespace === ref.namespace));
};

/** The GPUs a node holds, by what is known of each: its readings, keyed by their GPU. */
export const readingsOfNode = (index: GpuIndex, node: string, readings: readonly GpuReading[]): GpuReading[] =>
  readings.filter((reading) => nodeOfReading(index, reading) === node);

/** The values a Prometheus or exporter may label a node's series with: its name and its exporter pod's. */
export const nodeValuesOf = (index: GpuIndex, nodes: readonly string[]): string[] =>
  nodes.flatMap((node) => {
    const exporter = index.exporters.get(node);

    return exporter ? [node, exporter.pod] : [node];
  });

/** Whether the vendor of a node has a mapped exporter, so that its metrics can be read at all. */
export const metricsMapped = (node: GpuNode): boolean => node.vendors.some((vendor) => exporterOfVendor(vendor));

/**
 * The pods using a GPU: those the exporter names that the cluster confirms; else, on a node where a
 * single pod holds every GPU, that pod, as no other can use them.
 */
export const podsOfReading = (index: GpuIndex, node: string | undefined, reading: GpuReading): GpuPod[] => {
  const confirmed = confirmedPods(index, node, reading.pods);

  if (confirmed.length > 0 || !node) return confirmed;

  const onNode = index.podsByNode.get(node) ?? [];
  const gpus = index.nodes.get(node)?.gpus ?? 0;

  return onNode.length === 1 && onNode[0].devices >= gpus ? [onNode[0]] : [];
};
