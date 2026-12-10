/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * The normalized metrics of one GPU, or one MIG instance. Every exporter maps each of them or
 * says why it cannot; the page, the details, the checks and the AI tool read only these.
 */
export const gpuMetricIds = [
  "util",
  "engineActive",
  "memCopyUtil",
  "tensorActive",
  "dramActive",
  "fbUsed",
  "fbFree",
  "fbReserved",
  "fbTotal",
  "temp",
  "memTemp",
  "slowdownTemp",
  "power",
  "powerLimit",
  "smClock",
  "memClock",
  "throttleReasons",
  "thermalThrottleSeconds",
  "powerThrottleSeconds",
  "xid",
  "eccSbe",
  "eccDbe",
  "rowRemapFailed",
  "rowRemapUncorrectable",
  "retiredPending",
  "retiredDbe",
  "pcieRx",
  "pcieTx",
  "nvlinkRx",
  "nvlinkTx",
] as const;

export type GpuMetricId = (typeof gpuMetricIds)[number];

export type GpuUnit =
  | "percent"
  | "bytes"
  | "celsius"
  | "watts"
  | "mhz"
  | "seconds"
  | "count"
  | "flags"
  | "code"
  | "bytesPerSecond";

export type GpuMetricGroup = "utilisation" | "memory" | "thermal" | "power" | "clocks" | "health" | "interconnect";

export interface GpuCatalogEntry {
  readonly id: GpuMetricId;
  readonly title: string;
  readonly unit: GpuUnit;
  readonly group: GpuMetricGroup;
  /** A total since the driver loaded or the exporter started: read as an increase over a window. */
  readonly counter?: boolean;
  readonly help: string;
}

const entries: readonly GpuCatalogEntry[] = [
  {
    id: "util",
    title: "Utilisation",
    unit: "percent",
    group: "utilisation",
    help: "Share of time a kernel ran on the GPU, as nvidia-smi reports it. Not reported per MIG instance.",
  },
  {
    id: "engineActive",
    title: "Engine active",
    unit: "percent",
    group: "utilisation",
    help: "Share of time the graphics or compute engine was busy; also reported per MIG instance.",
  },
  {
    id: "memCopyUtil",
    title: "Memory copy",
    unit: "percent",
    group: "utilisation",
    help: "Share of time the memory was being read or written.",
  },
  {
    id: "tensorActive",
    title: "Tensor cores",
    unit: "percent",
    group: "utilisation",
    help: "Share of time the tensor cores were busy.",
  },
  {
    id: "dramActive",
    title: "DRAM active",
    unit: "percent",
    group: "utilisation",
    help: "Share of cycles the device memory interface was busy.",
  },
  { id: "fbUsed", title: "Memory used", unit: "bytes", group: "memory", help: "Framebuffer memory in use." },
  { id: "fbFree", title: "Memory free", unit: "bytes", group: "memory", help: "Framebuffer memory free." },
  {
    id: "fbReserved",
    title: "Memory reserved",
    unit: "bytes",
    group: "memory",
    help: "Framebuffer memory the driver keeps for itself.",
  },
  { id: "fbTotal", title: "Memory", unit: "bytes", group: "memory", help: "The GPU's framebuffer memory." },
  { id: "temp", title: "Temperature", unit: "celsius", group: "thermal", help: "The GPU's temperature." },
  { id: "memTemp", title: "Memory temperature", unit: "celsius", group: "thermal", help: "The memory's temperature." },
  {
    id: "slowdownTemp",
    title: "Slowdown temperature",
    unit: "celsius",
    group: "thermal",
    help: "The temperature at which the GPU slows itself down.",
  },
  { id: "power", title: "Power", unit: "watts", group: "power", help: "The board's power draw." },
  {
    id: "powerLimit",
    title: "Power limit",
    unit: "watts",
    group: "power",
    help: "The power limit the driver enforces.",
  },
  { id: "smClock", title: "SM clock", unit: "mhz", group: "clocks", help: "The streaming multiprocessors' clock." },
  { id: "memClock", title: "Memory clock", unit: "mhz", group: "clocks", help: "The memory's clock." },
  {
    id: "throttleReasons",
    title: "Clock events",
    unit: "flags",
    group: "clocks",
    help: "Why the clocks are held below their maximum: power cap, thermal or hardware slowdown.",
  },
  {
    id: "thermalThrottleSeconds",
    title: "Thermal throttling",
    unit: "seconds",
    group: "clocks",
    counter: true,
    help: "Time the clocks were held down for temperature.",
  },
  {
    id: "powerThrottleSeconds",
    title: "Power throttling",
    unit: "seconds",
    group: "clocks",
    counter: true,
    help: "Time the clocks were held down for power.",
  },
  {
    id: "xid",
    title: "Last XID",
    unit: "code",
    group: "health",
    help: "The last XID error the driver reported: a GPU, driver or application fault, by number.",
  },
  {
    id: "eccSbe",
    title: "ECC corrected",
    unit: "count",
    group: "health",
    counter: true,
    help: "Single-bit memory errors corrected since the driver loaded.",
  },
  {
    id: "eccDbe",
    title: "ECC uncorrectable",
    unit: "count",
    group: "health",
    counter: true,
    help: "Double-bit memory errors since the driver loaded: the data was lost.",
  },
  {
    id: "rowRemapFailed",
    title: "Row remap failed",
    unit: "count",
    group: "health",
    help: "1 when the GPU could not remap a failing memory row: it needs replacing.",
  },
  {
    id: "rowRemapUncorrectable",
    title: "Rows remapped (uncorrectable)",
    unit: "count",
    group: "health",
    counter: true,
    help: "Memory rows remapped after uncorrectable errors.",
  },
  {
    id: "retiredPending",
    title: "Retirement pending",
    unit: "count",
    group: "health",
    help: "Memory pages or rows waiting for a GPU reset to be retired.",
  },
  {
    id: "retiredDbe",
    title: "Pages retired (uncorrectable)",
    unit: "count",
    group: "health",
    counter: true,
    help: "Memory pages retired after double-bit errors, on GPUs before Ampere.",
  },
  { id: "pcieRx", title: "PCIe in", unit: "bytesPerSecond", group: "interconnect", help: "PCIe bytes received." },
  { id: "pcieTx", title: "PCIe out", unit: "bytesPerSecond", group: "interconnect", help: "PCIe bytes sent." },
  { id: "nvlinkRx", title: "NVLink in", unit: "bytesPerSecond", group: "interconnect", help: "NVLink bytes received." },
  { id: "nvlinkTx", title: "NVLink out", unit: "bytesPerSecond", group: "interconnect", help: "NVLink bytes sent." },
];

export const gpuCatalog: ReadonlyMap<GpuMetricId, GpuCatalogEntry> = new Map(entries.map((entry) => [entry.id, entry]));

export const gpuCatalogEntry = (id: GpuMetricId): GpuCatalogEntry => gpuCatalog.get(id)!;

/** What a GPU is, beyond its numbers. */
export type GpuValues = Partial<Record<GpuMetricId, number>>;

/**
 * How busy a GPU is: the larger of its utilisation and its engine activity, as the engine activity is
 * the only one a MIG instance reports and the more exact one where both exist.
 */
export const busyPercent = (values: GpuValues): number | undefined => {
  const candidates = [values.util, values.engineActive].filter((value): value is number => value !== undefined);

  return candidates.length > 0 ? Math.max(...candidates) : undefined;
};

/** The framebuffer's size: as reported, or what is used, free and reserved together. */
export const fbTotalOf = (values: GpuValues): number | undefined =>
  values.fbTotal ??
  (values.fbUsed !== undefined && values.fbFree !== undefined
    ? values.fbUsed + values.fbFree + (values.fbReserved ?? 0)
    : undefined);

/** The bits of the clock-event reasons that mean the GPU is slowed down rather than idle or capped as usual. */
export const throttleBits = [
  { bit: 0x08, reason: "hardware slowdown" },
  { bit: 0x20, reason: "software thermal" },
  { bit: 0x40, reason: "hardware thermal" },
  { bit: 0x80, reason: "power brake" },
] as const;

export const throttleReasonsOf = (flags: number | undefined): string[] =>
  flags === undefined
    ? []
    : throttleBits.filter(({ bit }) => Math.floor(flags / bit) % 2 === 1).map(({ reason }) => reason);

const formatBytes = (bytes: number) => {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let index = 0;

  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }

  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
};

export const formatGpuValue = (unit: GpuUnit, value: number): string => {
  switch (unit) {
    case "percent":
      return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} %`;
    case "bytes":
      return formatBytes(value);
    case "bytesPerSecond":
      return `${formatBytes(value)}/s`;
    case "celsius":
      return `${Math.round(value)} °C`;
    case "watts":
      return `${Math.round(value)} W`;
    case "mhz":
      return `${Math.round(value)} MHz`;
    case "seconds":
      return `${Math.round(value)} s`;
    case "flags":
      return throttleReasonsOf(value).join(", ") || "none";
    default:
      return String(Math.round(value));
  }
};

export const formatGpuMetric = (id: GpuMetricId, value: number): string =>
  formatGpuValue(gpuCatalogEntry(id).unit, value);
