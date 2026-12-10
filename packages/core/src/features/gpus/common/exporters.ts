/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { GpuMetricId } from "./catalog";
import type { GpuVendor } from "./resources";

/** A metric family an exporter may publish, and what multiplies its value into the catalog's unit. */
export interface GpuFamily {
  readonly name: string;
  readonly scale?: number;
}

/** The labels that carry what a series is about; the first non-empty one of each list wins. */
export interface GpuLabels {
  readonly uuid: readonly string[];
  readonly index: readonly string[];
  readonly model: readonly string[];
  /** In a Prometheus, the scrape may add its own node label; the exporter's own comes last. */
  readonly node: readonly string[];
  readonly migInstance: readonly string[];
  readonly migProfile: readonly string[];
  /** `exported_*` first: a scrape without `honor_labels` renames the exporter's own labels so. */
  readonly pod: readonly string[];
  readonly namespace: readonly string[];
  readonly container: readonly string[];
}

export interface GpuExporterDefinition {
  readonly id: string;
  readonly vendor: GpuVendor;
  readonly title: string;
  /** Label selectors that find its pods: one per way it is commonly installed. */
  readonly selectors: readonly string[];
  /** Names of the container port that serves the metrics; else `defaultPort`. */
  readonly portNames: readonly string[];
  readonly defaultPort: number;
  readonly path: string;
  readonly labels: GpuLabels;
  /** Newest names first: an exporter renamed its metrics with units, and both generations run. */
  readonly metrics: Partial<Record<GpuMetricId, readonly GpuFamily[]>>;
  /** Catalog metrics it never publishes, and why. */
  readonly notExposed: Partial<Record<GpuMetricId, string>>;
  /** The line of its configuration that adds a metric it can publish but does not by default. */
  readonly collectorLines: Partial<Record<GpuMetricId, string>>;
  /** Where those lines go. */
  readonly collectorNote: string;
  readonly install: string;
  readonly docs: readonly { readonly title: string; readonly url: string }[];
}

const mib = 1024 * 1024;

const dcgmCollectorLines: Partial<Record<GpuMetricId, string>> = {
  xid: "DCGM_FI_DEV_XID_ERRORS, gauge, Value of the last XID error encountered.",
  eccSbe: "DCGM_FI_DEV_ECC_SBE_VOL_TOTAL, counter, Total number of single-bit volatile ECC errors.",
  eccDbe: "DCGM_FI_DEV_ECC_DBE_VOL_TOTAL, counter, Total number of double-bit volatile ECC errors.",
  throttleReasons: "DCGM_FI_DEV_CLOCK_THROTTLE_REASONS, gauge, Current clock throttle reasons.",
  powerLimit: "DCGM_FI_DEV_POWER_MGMT_LIMIT, gauge, Power management limit (in W).",
  slowdownTemp: "DCGM_FI_DEV_SLOWDOWN_TEMP, gauge, Slowdown temperature (in C).",
  retiredPending: "DCGM_FI_DEV_RETIRED_PENDING, gauge, Pages pending retirement.",
  retiredDbe: "DCGM_FI_DEV_RETIRED_DBE, counter, Pages retired for double-bit errors.",
};

/**
 * NVIDIA's DCGM exporter, as the GPU Operator runs it and as its own chart does. Version 4.9 renamed
 * its metrics with their units (`DCGM_FI_DEV_GPU_UTIL` in percent became `DCGM_FI_DEV_GPU_UTIL_RATIO`),
 * so both names are listed, each with its scale. A pipeline that writes counters through
 * OpenTelemetry adds `_total`, which `familyNamesOf` accepts too.
 */
export const dcgmExporter: GpuExporterDefinition = {
  id: "dcgm",
  vendor: "nvidia",
  title: "NVIDIA DCGM exporter",
  selectors: ["app=nvidia-dcgm-exporter", "app.kubernetes.io/name=dcgm-exporter"],
  portNames: ["metrics", "gpu-metrics"],
  defaultPort: 9400,
  path: "/metrics",
  labels: {
    uuid: ["UUID", "uuid"],
    index: ["gpu"],
    model: ["modelName"],
    node: ["kubernetes_node", "k8s_node_name", "node", "Hostname"],
    migInstance: ["GPU_I_ID"],
    migProfile: ["GPU_I_PROFILE"],
    pod: ["exported_pod", "pod"],
    namespace: ["exported_namespace", "namespace"],
    container: ["exported_container", "container"],
  },
  metrics: {
    util: [{ name: "DCGM_FI_DEV_GPU_UTIL_RATIO", scale: 100 }, { name: "DCGM_FI_DEV_GPU_UTIL" }],
    engineActive: [
      { name: "DCGM_FI_PROF_GR_ENGINE_UTIL_RATIO", scale: 100 },
      { name: "DCGM_FI_PROF_GR_ENGINE_ACTIVE", scale: 100 },
    ],
    memCopyUtil: [{ name: "DCGM_FI_DEV_MEMORY_UTIL_RATIO", scale: 100 }, { name: "DCGM_FI_DEV_MEM_COPY_UTIL" }],
    tensorActive: [
      { name: "DCGM_FI_PROF_TENSOR_UTIL_RATIO", scale: 100 },
      { name: "DCGM_FI_PROF_PIPE_TENSOR_ACTIVE", scale: 100 },
    ],
    dramActive: [
      { name: "DCGM_FI_PROF_DRAM_UTIL_RATIO", scale: 100 },
      { name: "DCGM_FI_PROF_DRAM_ACTIVE", scale: 100 },
    ],
    fbUsed: [{ name: "DCGM_FI_DEV_FB_USED_BYTES" }, { name: "DCGM_FI_DEV_FB_USED", scale: mib }],
    fbFree: [{ name: "DCGM_FI_DEV_FB_FREE_BYTES" }, { name: "DCGM_FI_DEV_FB_FREE", scale: mib }],
    fbReserved: [{ name: "DCGM_FI_DEV_FB_RESERVED_BYTES" }, { name: "DCGM_FI_DEV_FB_RESERVED", scale: mib }],
    fbTotal: [{ name: "DCGM_FI_DEV_FB_CAPACITY_BYTES" }, { name: "DCGM_FI_DEV_FB_TOTAL", scale: mib }],
    temp: [{ name: "DCGM_FI_DEV_GPU_TEMP_CELSIUS" }, { name: "DCGM_FI_DEV_GPU_TEMP" }],
    memTemp: [{ name: "DCGM_FI_DEV_MEMORY_TEMP_CELSIUS" }, { name: "DCGM_FI_DEV_MEMORY_TEMP" }],
    slowdownTemp: [{ name: "DCGM_FI_DEV_GPU_TEMP_SLOWDOWN_CELSIUS" }, { name: "DCGM_FI_DEV_SLOWDOWN_TEMP" }],
    power: [{ name: "DCGM_FI_DEV_BOARD_POWER_WATTS" }, { name: "DCGM_FI_DEV_POWER_USAGE" }],
    powerLimit: [
      { name: "DCGM_FI_DEV_BOARD_POWER_LIMIT_ENFORCED_WATTS" },
      { name: "DCGM_FI_DEV_ENFORCED_POWER_LIMIT" },
      { name: "DCGM_FI_DEV_POWER_MGMT_LIMIT" },
    ],
    smClock: [{ name: "DCGM_FI_DEV_SM_CLOCK_HERTZ", scale: 1e-6 }, { name: "DCGM_FI_DEV_SM_CLOCK" }],
    memClock: [{ name: "DCGM_FI_DEV_MEMORY_CLOCK_HERTZ", scale: 1e-6 }, { name: "DCGM_FI_DEV_MEM_CLOCK" }],
    throttleReasons: [{ name: "DCGM_FI_DEV_CLOCKS_EVENT_REASONS" }, { name: "DCGM_FI_DEV_CLOCK_THROTTLE_REASONS" }],
    thermalThrottleSeconds: [
      { name: "DCGM_FI_DEV_GPU_THERMAL_THROTTLE_SECONDS_TOTAL" },
      // Microseconds of violation, from before the rename.
      { name: "DCGM_FI_DEV_THERMAL_VIOLATION", scale: 1e-6 },
    ],
    powerThrottleSeconds: [
      { name: "DCGM_FI_DEV_GPU_POWER_THROTTLE_SECONDS_TOTAL" },
      { name: "DCGM_FI_DEV_POWER_VIOLATION", scale: 1e-6 },
    ],
    xid: [{ name: "DCGM_FI_DEV_XID_ERROR" }, { name: "DCGM_FI_DEV_XID_ERRORS" }],
    eccSbe: [{ name: "DCGM_FI_DEV_ECC_SBE_VOL_TOTAL" }],
    eccDbe: [{ name: "DCGM_FI_DEV_ECC_DBE_VOL_TOTAL" }],
    rowRemapFailed: [{ name: "DCGM_FI_DEV_ROW_REMAP_FAILED" }, { name: "DCGM_FI_DEV_ROW_REMAP_FAILURE" }],
    rowRemapUncorrectable: [
      { name: "DCGM_FI_DEV_ROW_REMAP_UNCORRECTABLE_TOTAL" },
      { name: "DCGM_FI_DEV_UNCORRECTABLE_REMAPPED_ROWS" },
    ],
    retiredPending: [
      { name: "DCGM_FI_DEV_PAGE_RETIRED_PENDING" },
      { name: "DCGM_FI_DEV_RETIRED_PENDING" },
      { name: "DCGM_FI_DEV_ROW_REMAP_PENDING" },
    ],
    retiredDbe: [{ name: "DCGM_FI_DEV_PAGE_RETIRED_DBE_TOTAL" }, { name: "DCGM_FI_DEV_RETIRED_DBE" }],
    pcieRx: [{ name: "DCGM_FI_PROF_PCIE_RX_BYTES_PER_SECOND" }, { name: "DCGM_FI_PROF_PCIE_RX_BYTES" }],
    pcieTx: [{ name: "DCGM_FI_PROF_PCIE_TX_BYTES_PER_SECOND" }, { name: "DCGM_FI_PROF_PCIE_TX_BYTES" }],
    nvlinkRx: [{ name: "DCGM_FI_PROF_NVLINK_RX_BYTES_PER_SECOND" }, { name: "DCGM_FI_PROF_NVLINK_RX_BYTES" }],
    nvlinkTx: [{ name: "DCGM_FI_PROF_NVLINK_TX_BYTES_PER_SECOND" }, { name: "DCGM_FI_PROF_NVLINK_TX_BYTES" }],
  },
  notExposed: {},
  collectorLines: dcgmCollectorLines,
  collectorNote:
    "Add these lines to the exporter's collectors CSV; with the GPU Operator, in a ConfigMap that dcgmExporter.config names.",
  install:
    "Install NVIDIA's GPU Operator, which runs the DCGM exporter on every GPU node, or the dcgm-exporter Helm chart.",
  docs: [
    { title: "DCGM exporter", url: "https://github.com/NVIDIA/dcgm-exporter" },
    {
      title: "DCGM field identifiers",
      url: "https://docs.nvidia.com/datacenter/dcgm/latest/dcgm-api/dcgm-api-field-ids.html",
    },
    { title: "XID errors", url: "https://docs.nvidia.com/deploy/xid-errors/index.html" },
  ],
};

/** The exporters whose metrics are mapped. Other vendors' GPUs get detection, allocation and the object checks. */
export const gpuExporters: readonly GpuExporterDefinition[] = [dcgmExporter];

export const exporterOfVendor = (vendor: GpuVendor): GpuExporterDefinition | undefined =>
  gpuExporters.find((exporter) => exporter.vendor === vendor);

/** The names a family may carry: as published, and with the `_total` that OpenTelemetry adds to counters. */
export const familyNamesOf = (families: readonly GpuFamily[]): string[] =>
  families.flatMap(({ name }) => [name, `${name}_total`]);

/** The family of a sample's name, with its scale: the name as published or with `_total`. */
export const familyByName = (
  exporter: GpuExporterDefinition,
): ReadonlyMap<string, { metric: GpuMetricId; scale: number }> => {
  const byName = new Map<string, { metric: GpuMetricId; scale: number }>();

  for (const [metric, families] of Object.entries(exporter.metrics) as [GpuMetricId, readonly GpuFamily[]][]) {
    for (const family of families) {
      const entry = { metric, scale: family.scale ?? 1 };

      byName.set(family.name, entry);
      byName.set(`${family.name}_total`, entry);
    }
  }

  return byName;
};

/** The first label of the list with a value. */
export const firstLabel = (labels: Readonly<Record<string, string>>, names: readonly string[]): string | undefined => {
  for (const name of names) {
    const value = labels[name];

    if (value) return value;
  }

  return undefined;
};
