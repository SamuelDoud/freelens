/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecks } from "../all-checks";
import { gpuChecks } from "./gpus";

import type { KubeObject } from "@freelensapp/kube-object";

import type { GpuSignals } from "../../../gpus/common/view";
import type { CheckInputs } from "../finding";

const now = Date.parse("2026-12-10T12:00:00Z");
const longAgo = "2026-12-09T00:00:00Z";

const object = (kind: string, name: string, fields: Record<string, unknown>, namespace?: string) =>
  ({
    kind,
    metadata: { name, ...(namespace ? { namespace } : {}), uid: `${kind}-${name}`, creationTimestamp: longAgo },
    selfLink: `/x/${kind}/${name}`,
    ...fields,
  }) as unknown as KubeObject;

const gpuNode = (name: string, capacity = 1, allocatable = capacity) =>
  object("Node", name, {
    status: {
      capacity: { "nvidia.com/gpu": String(capacity) },
      allocatable: { "nvidia.com/gpu": String(allocatable) },
      conditions: [{ type: "Ready", status: "True", lastTransitionTime: longAgo }],
    },
  });

const gpuPod = (name: string, node: string | undefined, extra: { phase?: string; conditions?: unknown[] } = {}) =>
  object(
    "Pod",
    name,
    {
      spec: { ...(node ? { nodeName: node } : {}), containers: [{ resources: { limits: { "nvidia.com/gpu": "1" } } }] },
      status: { phase: extra.phase ?? "Running", startTime: longAgo, conditions: extra.conditions ?? [] },
    },
    "ml",
  );

const exporterPod = (node: string) =>
  object(
    "Pod",
    `nvidia-dcgm-exporter-${node}`,
    {
      metadata: {
        name: `nvidia-dcgm-exporter-${node}`,
        namespace: "gpu-operator",
        uid: `exporter-${node}`,
        labels: { app: "nvidia-dcgm-exporter" },
      },
      spec: { nodeName: node, containers: [] },
      status: { phase: "Running" },
    },
    "gpu-operator",
  );

const inputs = (given: Partial<CheckInputs>): CheckInputs => ({
  pods: [],
  services: [],
  ingresses: [],
  ingressClasses: [],
  persistentVolumeClaims: [],
  nodes: [],
  deployments: [],
  statefulSets: [],
  cronJobs: [],
  horizontalPodAutoscalers: [],
  podDisruptionBudgets: [],
  networkPolicies: [],
  validatingWebhookConfigurations: [],
  mutatingWebhookConfigurations: [],
  configMaps: [],
  secrets: [],
  daemonSets: [],
  now,
  ...given,
});

const signals = (given: Partial<GpuSignals>): GpuSignals => ({
  at: now,
  source: "prometheus",
  notCollected: [],
  idleSettings: { thresholdPercent: 5, windowMinutes: 60 },
  ...given,
});

const found = (given: Partial<CheckInputs>) => runChecks(inputs(given), gpuChecks);

describe("the GPU checks", () => {
  it("find nothing, and read no pod, on a cluster without GPU nodes", () => {
    const pods = new Proxy([] as KubeObject[], {
      get: () => {
        throw new Error("read the pods");
      },
    });

    expect(found({ nodes: [object("Node", "cpu", { status: { capacity: { cpu: "4" } } })], pods })).toEqual([]);
  });

  it("name a pod that waits for GPUs, with the scheduler's message", () => {
    const pending = gpuPod("waiting", undefined, {
      phase: "Pending",
      conditions: [
        {
          type: "PodScheduled",
          status: "False",
          reason: "Unschedulable",
          message: "0/3 nodes are available: 3 Insufficient nvidia.com/gpu.",
          lastTransitionTime: longAgo,
        },
      ],
    });

    expect(found({ nodes: [gpuNode("gpu-a")], pods: [pending] })).toEqual([
      expect.objectContaining({
        checkId: "gpu-pending",
        name: "waiting",
        message: "Waiting for 1 × nvidia.com/gpu: 0/3 nodes are available: 3 Insufficient nvidia.com/gpu.",
      }),
    ]);
  });

  it("find a node whose device plugin reports fewer GPUs allocatable", () => {
    expect(found({ nodes: [gpuNode("gpu-a", 8, 6)] })).toEqual([
      expect.objectContaining({ checkId: "gpu-unhealthy", message: "2 unhealthy: nvidia.com/gpu 6 of 8 allocatable" }),
    ]);
  });

  it("find a GPU node without the exporter that runs on the others", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a"), gpuNode("gpu-b")],
      pods: [exporterPod("gpu-a")],
    });

    expect(findings.map(({ checkId, name }) => [checkId, name])).toEqual([["gpu-exporter-missing", "gpu-b"]]);
  });

  it("nag no node of a cluster where no exporter runs at all", () => {
    expect(found({ nodes: [gpuNode("gpu-a"), gpuNode("gpu-b")] })).toEqual([]);
  });

  it("name the pod holding an idle GPU, and ignore a pod a pipeline stamped on another", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a"), gpuNode("gpu-b")],
      pods: [gpuPod("inference", "gpu-a"), exporterPod("gpu-a"), exporterPod("gpu-b")],
      gpuSignals: signals({
        idle: [
          {
            node: "gpu-a",
            uuid: "GPU-a",
            pods: [{ namespace: "ml", name: "inference" }],
            maxBusy: 0,
            fbUsed: 22 * 2 ** 30,
          },
          { node: "gpu-b", uuid: "GPU-b", pods: [{ namespace: "telemetry", name: "collector" }], maxBusy: 0 },
        ],
      }),
    });

    expect(findings).toEqual([
      expect.objectContaining({
        checkId: "gpu-idle",
        severity: "warning",
        name: "inference",
        message: "1 GPU under 5 % for 1 h (at most 0 %), holding 22.0 GiB of GPU memory",
      }),
    ]);
  });

  it("count only the GPUs a pod holds, though the node's other GPUs are idle too", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a", 4)],
      pods: [gpuPod("inference", "gpu-a")],
      gpuSignals: signals({
        idle: [
          { node: "gpu-a", uuid: "GPU-0", pods: [{ namespace: "ml", name: "inference" }], maxBusy: 0 },
          { node: "gpu-a", uuid: "GPU-1", pods: [], maxBusy: 0 },
          { node: "gpu-a", uuid: "GPU-2", pods: [], maxBusy: 0 },
          { node: "gpu-a", uuid: "GPU-3", pods: [], maxBusy: 0 },
        ],
      }),
    });

    expect(findings.map(({ message }) => message)).toEqual(["1 GPU under 5 % for 1 h (at most 0 %)"]);
  });

  it("call every GPU pod of a node idle when the exporter names no pod and every GPU was idle", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a", 2)],
      pods: [gpuPod("whole", "gpu-a")],
      gpuSignals: signals({
        idle: [
          { node: "gpu-a", uuid: "GPU-0", pods: [], maxBusy: 1 },
          { node: "gpu-a", uuid: "GPU-1", pods: [], maxBusy: 0 },
        ],
      }),
    });

    expect(findings.map(({ name, message }) => [name, message])).toEqual([
      ["whole", "1 GPU under 5 % for 1 h (at most 1 %)"],
    ]);
  });

  it("do not call a pod idle before it ran for the whole window", () => {
    const young = gpuPod("young", "gpu-a");

    (young as unknown as { status: { startTime: string } }).status.startTime = "2026-12-10T11:30:00Z";

    expect(
      found({
        nodes: [gpuNode("gpu-a")],
        pods: [young],
        gpuSignals: signals({ idle: [{ node: "gpu-a", uuid: "GPU-a", pods: [], maxBusy: 0 }] }),
      }),
    ).toEqual([]);
  });

  it("grade XID errors by what they mean", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a", 2)],
      gpuSignals: signals({
        xid: [
          { node: "gpu-a", uuid: "GPU-0", index: "0", pods: [], xid: 79 },
          { node: "gpu-a", uuid: "GPU-1", index: "1", pods: [], xid: 13 },
        ],
      }),
    });

    expect(findings.map(({ severity, message }) => [severity, message])).toEqual([
      ["critical", "XID 79 (GPU has fallen off the bus) on GPU 0 (GPU-0)"],
      ["info", "XID 13 (graphics engine exception, usually the application) on GPU 1 (GPU-1)"],
    ]);
  });

  it("find memory errors and throttling on the GPU's node", () => {
    const findings = found({
      nodes: [gpuNode("gpu-a")],
      gpuSignals: signals({
        memory: [{ node: "gpu-a", uuid: "GPU-0", index: "0", pods: [], kind: "remap-failed", value: 1 }],
        throttle: [{ node: "gpu-a", uuid: "GPU-0", index: "0", pods: [], reasons: ["hardware thermal"], share: 0.5 }],
      }),
    });

    expect(findings.map(({ checkId, severity }) => [checkId, severity])).toEqual([
      ["gpu-memory-errors", "critical"],
      ["gpu-throttled", "warning"],
    ]);
  });

  it("ignore a GPU of a node that is not this cluster's", () => {
    expect(
      found({
        nodes: [gpuNode("gpu-a")],
        gpuSignals: signals({ xid: [{ node: "elsewhere", pods: [], xid: 79 }] }),
      }),
    ).toEqual([]);
  });
});
