/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { confirmedPods, gpuIndexOf, gpuNodesOf, nodeOfReading, podsOfReading } from "./attribution";

import type { GpuReading } from "./readings";

const gpuNode = (name: string, gpus = 1) => ({
  metadata: { name, uid: name },
  status: { capacity: { "nvidia.com/gpu": String(gpus) }, allocatable: { "nvidia.com/gpu": String(gpus) } },
});

const plainNode = (name: string) => ({ metadata: { name }, status: { capacity: { cpu: "4" } } });

const pod = (
  namespace: string,
  name: string,
  node: string | undefined,
  gpus: number,
  phase = "Running",
  labels = {},
) => ({
  metadata: { name, namespace, labels },
  spec: {
    ...(node ? { nodeName: node } : {}),
    containers: [{ resources: gpus > 0 ? { limits: { "nvidia.com/gpu": String(gpus) } } : {} }],
  },
  status: { phase },
});

const reading = (node: string, pods: { namespace: string; name: string }[] = []): GpuReading => ({
  key: `${node}/0`,
  node,
  index: "0",
  pods,
  values: { util: 0 },
  at: 0,
});

describe("the GPU index", () => {
  it("does not look at a single pod on a cluster without GPU nodes", () => {
    const pods = new Proxy([] as object[], {
      get: () => {
        throw new Error("read the pods");
      },
    });

    expect(gpuIndexOf(gpuNodesOf([plainNode("a"), plainNode("b")]), pods).nodes.size).toBe(0);
  });

  it("finds the GPU pods by node, the pending ones, and the exporter of each GPU node", () => {
    const nodes = gpuNodesOf([gpuNode("gpu-a"), gpuNode("gpu-b"), plainNode("cpu-a")]);
    const index = gpuIndexOf(nodes, [
      pod("ml", "inference", "gpu-a", 1),
      pod("ml", "waiting", undefined, 2, "Pending"),
      pod("web", "frontend", "cpu-a", 0),
      pod("telemetry", "collector", "gpu-b", 0),
      pod("gpu-operator", "nvidia-dcgm-exporter-x", "gpu-a", 0, "Running", { app: "nvidia-dcgm-exporter" }),
      pod("ml", "done", "gpu-b", 1, "Succeeded"),
    ]);

    expect(index.podsByNode.get("gpu-a")?.map(({ name }) => name)).toEqual(["inference"]);
    expect(index.podsByNode.has("gpu-b")).toBe(false);
    expect(index.pending.map(({ name }) => name)).toEqual(["waiting"]);
    expect(index.exporters.get("gpu-a")).toEqual({
      exporter: "dcgm",
      node: "gpu-a",
      namespace: "gpu-operator",
      pod: "nvidia-dcgm-exporter-x",
      port: 9400,
    });
    expect(nodeOfReading(index, { node: "nvidia-dcgm-exporter-x" })).toBe("gpu-a");
  });

  it("believes a pod a series names only when the pod asks for GPUs on that node", () => {
    const index = gpuIndexOf(gpuNodesOf([gpuNode("gpu-a"), gpuNode("gpu-b", 2)]), [
      pod("ml", "inference", "gpu-a", 1),
      pod("telemetry", "collector", "gpu-b", 0),
    ]);

    // A pipeline stamped its own pod on the series of an idle GPU.
    expect(confirmedPods(index, "gpu-b", [{ namespace: "telemetry", name: "collector" }])).toEqual([]);
    expect(confirmedPods(index, "gpu-a", [{ namespace: "ml", name: "inference" }]).map(({ name }) => name)).toEqual([
      "inference",
    ]);
  });

  it("gives a GPU to the only pod that holds every GPU of its node, when the exporter names none", () => {
    const index = gpuIndexOf(gpuNodesOf([gpuNode("gpu-a"), gpuNode("gpu-b", 2)]), [
      pod("ml", "whole", "gpu-a", 1),
      pod("ml", "half", "gpu-b", 1),
    ]);

    expect(podsOfReading(index, "gpu-a", reading("gpu-a")).map(({ name }) => name)).toEqual(["whole"]);
    expect(podsOfReading(index, "gpu-b", reading("gpu-b"))).toEqual([]);
  });
});
