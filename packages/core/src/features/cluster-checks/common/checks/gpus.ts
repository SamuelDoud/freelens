/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { confirmedPods, gpuIndexOf, gpuNodesOf, nodeOfReading } from "../../../gpus/common/attribution";
import { formatGpuValue } from "../../../gpus/common/catalog";
import { exporterOfVendor } from "../../../gpus/common/exporters";
import { throttleShare, throttleWindowMinutes } from "../../../gpus/common/promql";
import { requestsText } from "../../../gpus/common/resources";
import { xidSeverity, xidText } from "../../../gpus/common/xid";
import { isLoaded } from "../finding";
import { ageMs, conditionOf, minutes, raw } from "./shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { GpuIndex, GpuPod } from "../../../gpus/common/attribution";
import type { GpuSignalGpu } from "../../../gpus/common/view";
import type { CheckDefinition, CheckInputs, Finding, FindingFactory } from "../finding";

/** The GPU index of a run: one pass over the pods, shared by every GPU check of the run. */
const indexOf = (inputs: CheckInputs): GpuIndex => gpuIndexOf(gpuNodesOf(inputs.nodes), inputs.pods);

const nodeObjects = new WeakMap<readonly KubeObject[], Map<string, KubeObject>>();

const nodeObjectOf = (inputs: CheckInputs, name: string): KubeObject | undefined => {
  let byName = nodeObjects.get(inputs.nodes);

  if (!byName) {
    const gpuNodes = gpuNodesOf(inputs.nodes);

    byName = new Map(
      inputs.nodes.filter((node) => gpuNodes.has(node.metadata.name)).map((node) => [node.metadata.name, node]),
    );
    nodeObjects.set(inputs.nodes, byName);
  }

  return byName.get(name);
};

const gpuName = (gpu: GpuSignalGpu) =>
  [
    gpu.index !== undefined ? `GPU ${gpu.index}` : "GPU",
    gpu.mig !== undefined ? `MIG ${gpu.mig}` : undefined,
    gpu.uuid ? `(${gpu.uuid.slice(0, 12)})` : undefined,
  ]
    .filter(Boolean)
    .join(" ");

const podsText = (pods: readonly GpuPod[]) =>
  pods.length > 0 ? `, used by ${pods.map(({ namespace, name }) => `${namespace}/${name}`).join(", ")}` : "";

/** A finding on the node of a GPU that a metric names; nothing for a node that is not one of this cluster's. */
const onNodeOf = (
  inputs: CheckInputs,
  index: GpuIndex,
  gpu: GpuSignalGpu,
  finding: FindingFactory,
  message: (pods: readonly GpuPod[]) => string,
  severity: Finding["severity"] | undefined,
  evidence: string,
): Finding[] => {
  const node = nodeOfReading(index, gpu);
  const object = node && nodeObjectOf(inputs, node);

  return object ? [finding(object, message(confirmedPods(index, node, gpu.pods)), severity, evidence)] : [];
};

const formatMinutes = (count: number) => (count % 60 === 0 ? `${count / 60} h` : `${count} min`);

export const gpuChecks: readonly CheckDefinition[] = [
  {
    id: "gpu-pending",
    title: "Pod waiting for GPUs",
    severity: "warning",
    remedy:
      "The scheduler finds no node with the GPUs the pod asks for: every GPU is taken, the GPU nodes are tainted or full, or none has the asked resource. Free GPUs, add GPU nodes, or ask for fewer.",
    run: (inputs, finding) =>
      indexOf(inputs).pending.flatMap(({ pod, requests }) => {
        const scheduled = conditionOf(pod as unknown as KubeObject, "PodScheduled");

        if (scheduled?.status !== "False" || scheduled.reason !== "Unschedulable") return [];
        if (ageMs(scheduled.lastTransitionTime ?? pod.metadata.creationTimestamp, inputs.now) < minutes(2)) return [];

        const message = (scheduled.message ?? "").slice(0, 300);

        return [
          finding(
            pod as unknown as KubeObject,
            `Waiting for ${requestsText(requests)}${message ? `: ${message}` : ""}`,
            undefined,
            requestsText(requests),
          ),
        ];
      }),
  },
  {
    id: "gpu-unhealthy",
    title: "GPU not healthy",
    severity: "warning",
    remedy:
      "The device plugin reports fewer GPUs allocatable than the node has: it found some unhealthy, often after an XID error. Drain the node and reset or replace the GPU; the device plugin's logs name the device.",
    run: (inputs, finding) =>
      [...indexOf(inputs).nodes.values()].flatMap((node) => {
        const object = node.unhealthy > 0 ? nodeObjectOf(inputs, node.name) : undefined;

        if (!object) return [];

        const resources = node.resources
          .filter(({ capacity, allocatable }) => allocatable < capacity)
          .map(({ name, capacity, allocatable }) => `${name} ${allocatable} of ${capacity}`)
          .join(", ");

        return [
          finding(object, `${node.unhealthy} unhealthy: ${resources} allocatable`, undefined, String(node.unhealthy)),
        ];
      }),
  },
  {
    id: "gpu-exporter-missing",
    title: "GPU node not monitored",
    severity: "warning",
    remedy:
      "The GPU metrics exporter runs on the other GPU nodes but not on this one, so its GPUs' health and use are not measured. Check the exporter's DaemonSet: its node selector, tolerations, and the pod's events on this node.",
    run: (inputs, finding) => {
      if (!isLoaded(inputs, "pods")) return [];

      const index = indexOf(inputs);
      const monitoredVendors = new Set(
        [...index.exporters.keys()].flatMap((node) => index.nodes.get(node)?.vendors ?? []),
      );

      return [...index.nodes.values()].flatMap((node) => {
        const vendor = node.vendors.find((each) => monitoredVendors.has(each) && exporterOfVendor(each));

        if (!vendor || index.exporters.has(node.name) || !node.ready) return [];
        if (ageMs(node.readySince, inputs.now) < minutes(10)) return [];

        const object = nodeObjectOf(inputs, node.name);

        return object ? [finding(object, `No ${exporterOfVendor(vendor)!.title} pod runs on this node`)] : [];
      });
    },
  },
  {
    id: "gpu-idle",
    title: "GPU idle",
    severity: "warning",
    remedy:
      "The pod holds GPUs it does not use, so no other pod can have them. Scale it down while it has no work, or ask for fewer GPUs. An inference server waiting for requests holds its GPU too: clear the finding if that is intended. The threshold and the window are set at the top of the Checks page.",
    run: (inputs, finding) => {
      const signals = inputs.gpuSignals;

      if (!signals?.idle) return [];

      const index = indexOf(inputs);
      const { thresholdPercent, windowMinutes } = signals.idleSettings;
      const byPod = new Map<GpuPod, { gpus: number; maxBusy: number; fbUsed: number; shared: boolean }>();
      const unnamedByNode = new Map<string, { count: number; maxBusy: number; named: boolean }>();

      for (const gpu of signals.idle) {
        const node = nodeOfReading(index, gpu);

        if (!node) continue;

        const pods = confirmedPods(index, node, gpu.pods);
        const byNode = unnamedByNode.get(node) ?? { count: 0, maxBusy: 0, named: false };

        byNode.count += 1;
        byNode.maxBusy = Math.max(byNode.maxBusy, gpu.maxBusy);
        byNode.named ||= gpu.pods.length > 0;
        unnamedByNode.set(node, byNode);

        for (const pod of pods) {
          const entry = byPod.get(pod) ?? { gpus: 0, maxBusy: 0, fbUsed: 0, shared: false };

          entry.gpus += 1;
          entry.maxBusy = Math.max(entry.maxBusy, gpu.maxBusy);
          entry.fbUsed += gpu.fbUsed ?? 0;
          entry.shared ||= pods.length > 1;
          byPod.set(pod, entry);
        }
      }

      // An exporter that names no pod on any GPU of a node: when every GPU of the node was idle, so
      // was every GPU pod on it, with all the GPUs it holds.
      for (const [node, { count, maxBusy, named }] of unnamedByNode) {
        if (named || count < (index.nodes.get(node)?.gpus ?? Number.POSITIVE_INFINITY)) continue;

        for (const pod of index.podsByNode.get(node) ?? []) {
          if (!byPod.has(pod)) byPod.set(pod, { gpus: pod.devices, maxBusy, fbUsed: 0, shared: false });
        }
      }

      return [...byPod].flatMap(([pod, { gpus, maxBusy, fbUsed, shared }]) => {
        const started = raw(pod.pod as unknown as KubeObject).status?.startTime as string | undefined;

        if (pod.phase !== "Running" || ageMs(started, inputs.now) < minutes(windowMinutes)) return [];

        const parts = [
          `${gpus} GPU${gpus === 1 ? "" : "s"} under ${thresholdPercent} % for ${formatMinutes(windowMinutes)} (at most ${formatGpuValue("percent", maxBusy)})`,
          fbUsed > 0 ? `holding ${formatGpuValue("bytes", fbUsed)} of GPU memory` : undefined,
          shared ? "shared with other pods" : undefined,
        ];

        return [finding(pod.pod as unknown as KubeObject, parts.filter(Boolean).join(", "), undefined, "idle")];
      });
    },
  },
  {
    id: "gpu-xid",
    title: "GPU XID error",
    severity: "critical",
    remedy:
      "The GPU driver reported an XID error in the last hour. A hardware or driver fault (such as 48, 79, 94, 95, 119) needs the node drained and the GPU reset or replaced; 13, 31 and 43 usually come from the application. NVIDIA's XID catalog says what each number means.",
    run: (inputs, finding) => {
      const signals = inputs.gpuSignals;

      if (!signals?.xid) return [];

      const index = indexOf(inputs);

      return signals.xid.flatMap((gpu) =>
        onNodeOf(
          inputs,
          index,
          gpu,
          finding,
          (pods) => `${xidText(gpu.xid)} on ${gpuName(gpu)}${podsText(pods)}`,
          xidSeverity(gpu.xid),
          `${gpu.uuid ?? gpu.index}:${gpu.xid}`,
        ),
      );
    },
  },
  {
    id: "gpu-memory-errors",
    title: "GPU memory errors",
    severity: "critical",
    remedy:
      "Uncorrectable ECC errors lose data, and a failed row remap means the GPU's memory can no longer heal itself: drain the node and have the GPU replaced. A retirement waiting for a reset takes effect when the GPU is reset: drain the node and reset it.",
    run: (inputs, finding) => {
      const signals = inputs.gpuSignals;

      if (!signals?.memory) return [];

      const index = indexOf(inputs);
      const since = signals.source === "prometheus" ? "in the last 24 h" : "since the driver loaded";

      return signals.memory.flatMap((gpu) =>
        onNodeOf(
          inputs,
          index,
          gpu,
          finding,
          (pods) => {
            const what =
              gpu.kind === "dbe"
                ? `${Math.round(gpu.value)} uncorrectable ECC errors ${since}`
                : gpu.kind === "remap-failed"
                  ? "row remapping failed: the GPU needs replacing"
                  : "memory retirement waiting for a GPU reset";

            return `${gpuName(gpu)}: ${what}${podsText(pods)}`;
          },
          gpu.kind === "retired-pending" ? "warning" : "critical",
          `${gpu.uuid ?? gpu.index}:${gpu.kind}`,
        ),
      );
    },
  },
  {
    id: "gpu-throttled",
    title: "GPU throttled",
    severity: "warning",
    remedy:
      "The GPU slowed itself down for heat, a hardware slowdown or a power brake, not for the usual power cap. Check the node's cooling and power supply; a GPU that keeps doing so may be failing.",
    run: (inputs, finding) => {
      const signals = inputs.gpuSignals;

      if (!signals?.throttle) return [];

      const index = indexOf(inputs);

      return signals.throttle
        .filter(({ share }) => share > throttleShare)
        .flatMap((gpu) =>
          onNodeOf(
            inputs,
            index,
            gpu,
            finding,
            (pods) =>
              `${gpuName(gpu)} throttled ${Math.round(gpu.share * 100)} % of the last ${throttleWindowMinutes} min${gpu.reasons.length > 0 ? ` (${gpu.reasons.join(", ")})` : ""}${podsText(pods)}`,
            undefined,
            `${gpu.uuid ?? gpu.index}:throttle`,
          ),
        );
    },
  },
];
