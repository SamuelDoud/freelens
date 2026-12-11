/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { gpuIndexOf, gpuNodesOf } from "./attribution";
import { formatGpuHealth, maxHealthChars } from "./health-text";

import type { GpuReading } from "./readings";
import type { GpuView } from "./view";

const gpuNode = (name: string) => ({
  metadata: { name, labels: { "nvidia.com/gpu.product": "NVIDIA-L4" } },
  status: { capacity: { "nvidia.com/gpu": "1" }, allocatable: { "nvidia.com/gpu": "1" } },
});

const pod = (namespace: string, name: string, node: string) => ({
  metadata: { name, namespace },
  spec: { nodeName: node, containers: [{ resources: { limits: { "nvidia.com/gpu": "1" } } }] },
  status: { phase: "Running" },
});

const reading = (node: string, pods: { namespace: string; name: string }[]): GpuReading => ({
  key: `${node}-gpu`,
  node,
  index: "0",
  pods,
  values: { util: 3, fbUsed: 2 ** 30, fbFree: 2 ** 30, temp: 40 },
  at: 0,
});

const view = (readings: GpuReading[]): GpuView => ({
  at: 0,
  range: "live",
  liveSource: "prometheus",
  sources: [{ id: "prometheus", state: "available" }],
  intervalSeconds: 30,
  readings,
  fleet: { source: "prometheus", gpus: readings.length, busyAvg: 3, at: 0 },
  live: {},
  charts: [],
  missing: ["eccDbe", "throttleReasons", "xid"],
});

describe("gpu_health's text", () => {
  const nodes = gpuNodesOf(Array.from({ length: 300 }, (_, index) => gpuNode(`gpu-${index}`)));
  const index = gpuIndexOf(nodes, [pod("ml", "inference", "gpu-0"), pod("other", "batch", "gpu-1")]);
  const readings = Array.from({ length: 300 }, (_, position) =>
    reading(`gpu-${position}`, position === 0 ? [{ namespace: "ml", name: "inference" }] : []),
  );

  it("stays bounded on a large fleet, and says what is not collected rather than healthy", () => {
    const text = formatGpuHealth({ index, scope: {}, view: view(readings), findings: [], podsLoaded: true });

    expect(text.length).toBeLessThanOrEqual(maxHealthChars);
    expect(text).toContain("GPUs: 300 on 300 nodes (300 × NVIDIA L4)");
    expect(text).toContain("the 10 worst of 300");
    expect(text).toContain("Not collected by the exporter, so unknown (not healthy): ECC uncorrectable, Clock events");
    expect(text).toContain("XID: none reported");
  });

  it("keeps to a namespace's pods and their GPUs", () => {
    const text = formatGpuHealth({
      index,
      scope: { namespace: "ml" },
      view: view(readings),
      findings: [
        { checkId: "gpu-idle", severity: "warning", kind: "Pod", name: "inference", namespace: "ml", message: "idle" },
        { checkId: "gpu-idle", severity: "warning", kind: "Pod", name: "batch", namespace: "other", message: "idle" },
      ],
      podsLoaded: true,
    });

    expect(text).toContain("gpu-0 GPU 0: busy 3 %");
    expect(text).toContain("pods: ml/inference");
    expect(text).toContain("  - [warning] Pod ml/inference: idle");
    expect(text).not.toContain("other/batch");
    expect(text).not.toContain("gpu-1 GPU");
  });

  it("lists the findings of every check, a few of each, so that no check is cut off by another", () => {
    const idle = Array.from({ length: 40 }, (_, position) => ({
      checkId: "gpu-idle",
      title: "GPU idle",
      severity: "warning",
      kind: "Pod",
      name: `p${position}`,
      namespace: "ml",
      message: "idle",
    }));
    const text = formatGpuHealth({
      index,
      scope: {},
      findings: [
        ...idle,
        {
          checkId: "gpu-throttled",
          title: "GPU throttled",
          severity: "warning",
          kind: "Node",
          name: "gpu-3",
          message: "hot",
        },
      ],
      podsLoaded: true,
    });

    expect(text).toContain("- GPU idle: 40");
    expect(text).toContain("  - and 35 more");
    expect(text).toContain("- GPU throttled: 1");
    expect(text).toContain("Node gpu-3: hot");
  });

  it("names the GPU nodes when asked about one that is not", () => {
    expect(formatGpuHealth({ index, scope: { node: "cpu-1" }, findings: [], podsLoaded: true })).toMatch(
      /^cpu-1 is not a node with GPUs/,
    );
  });
});
