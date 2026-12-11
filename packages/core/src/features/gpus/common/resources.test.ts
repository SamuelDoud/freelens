/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { deviceCount, gpuNodeOf, gpuResourceOf, podGpuRequests } from "./resources";

const node = (capacity: Record<string, string>, allocatable = capacity, labels: Record<string, string> = {}) => ({
  metadata: { name: "n", uid: "u", labels },
  status: {
    capacity: { cpu: "8", memory: "32Gi", ...capacity },
    allocatable: { cpu: "8", memory: "32Gi", ...allocatable },
    conditions: [{ type: "Ready", status: "True", lastTransitionTime: "2026-12-01T00:00:00Z" }],
  },
});

describe("GPU resources", () => {
  it.each([
    ["nvidia.com/gpu", "nvidia", false, true],
    ["nvidia.com/gpu.shared", "nvidia", false, true],
    ["nvidia.com/mig-1g.10gb", "nvidia", true, true],
    ["amd.com/gpu", "amd", false, true],
    ["aws.amazon.com/neuron", "neuron", false, true],
    ["aws.amazon.com/neurondevice", "neuron", false, true],
    ["aws.amazon.com/neuroncore", "neuron", false, false],
    ["gpu.intel.com/i915", "intel", false, true],
    ["gpu.intel.com/millicores", "intel", false, false],
    ["habana.ai/gaudi", "gaudi", false, true],
  ])("knows %s", (name, vendor, mig, device) => {
    expect(gpuResourceOf(name)).toEqual({ vendor, mig, device });
  });

  it.each(["cpu", "memory", "ephemeral-storage", "hugepages-2Mi", "example.com/foo", "nvidia.com/rdma"])(
    "leaves %s alone",
    (name) => {
      expect(gpuResourceOf(name)).toBeUndefined();
    },
  );
});

describe("a node's GPUs", () => {
  it("is nothing for a node without GPU capacity", () => {
    expect(gpuNodeOf(node({}))).toBeUndefined();
  });

  it("counts devices, MIG instances apart, and the unhealthy ones", () => {
    const gpus = gpuNodeOf(
      node(
        { "nvidia.com/gpu": "4", "nvidia.com/mig-1g.10gb": "7" },
        { "nvidia.com/gpu": "3", "nvidia.com/mig-1g.10gb": "7" },
        { "nvidia.com/gpu.product": "NVIDIA-H100-80GB-HBM3" },
      ),
    );

    expect(gpus).toMatchObject({
      vendors: ["nvidia"],
      gpus: 4,
      migInstances: 7,
      unhealthy: 1,
      model: "NVIDIA H100 80GB HBM3",
      ready: true,
    });
  });
});

describe("a pod's GPU requests", () => {
  it("adds the containers' limits and takes the largest init container", () => {
    const requests = podGpuRequests({
      spec: {
        containers: [
          { resources: { limits: { "nvidia.com/gpu": "1", cpu: "2" } } },
          { resources: { limits: { "nvidia.com/gpu": "2" } } },
        ],
        initContainers: [{ resources: { limits: { "nvidia.com/gpu": "1" } } }],
      },
    });

    expect([...requests!]).toEqual([["nvidia.com/gpu", 3]]);
    expect(deviceCount(requests)).toBe(3);
  });

  it("is nothing for a pod that asks for no GPU", () => {
    expect(podGpuRequests({ spec: { containers: [{ resources: { limits: { cpu: "1" } } }] } })).toBeUndefined();
  });
});
