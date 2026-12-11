/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { gpuMetricIds } from "./catalog";
import { familyByName, firstLabel } from "./exporters";

import type { GpuMetricId, GpuValues } from "./catalog";
import type { GpuExporterDefinition } from "./exporters";

export interface GpuPodRef {
  readonly namespace: string;
  readonly name: string;
  readonly container?: string;
}

/** What one GPU, or one MIG instance, reported in one sample. */
export interface GpuReading {
  /** The GPU's UUID with its MIG instance, or the node and index when the exporter gives no UUID. */
  readonly key: string;
  /** The node as the series names it; the renderer resolves it against the cluster's nodes. */
  readonly node?: string;
  /** The exporter pod it was read from, when it was read from the exporter itself. */
  readonly exporterPod?: string;
  readonly uuid?: string;
  readonly index?: string;
  readonly model?: string;
  readonly mig?: { readonly instance: string; readonly profile?: string };
  /** The pods the exporter says use the GPU, as it says: checked against the API before they are shown. */
  readonly pods: readonly GpuPodRef[];
  readonly values: GpuValues;
  readonly at: number;
}

/** One sample of a metric family with its labels, from the exporter's text or a Prometheus answer. */
export interface LabelledSample {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

/** Every label an exporter's series may carry, for a reduction that keeps them all. */
export const labelNamesOf = (exporter: GpuExporterDefinition): string[] => [
  ...new Set(Object.values(exporter.labels).flat()),
];

export const gpuKeyOf = (exporter: GpuExporterDefinition, labels: Readonly<Record<string, string>>, node?: string) => {
  const uuid = firstLabel(labels, exporter.labels.uuid);
  const mig = firstLabel(labels, exporter.labels.migInstance);
  const base =
    uuid ??
    `${node ?? firstLabel(labels, exporter.labels.node) ?? "?"}/${firstLabel(labels, exporter.labels.index) ?? "?"}`;

  return mig ? `${base}/mig-${mig}` : base;
};

interface Builder {
  key: string;
  node?: string;
  uuid?: string;
  index?: string;
  model?: string;
  mig?: { instance: string; profile?: string };
  pods: Map<string, GpuPodRef>;
  values: Partial<Record<GpuMetricId, number>>;
}

/**
 * The readings of the samples, one per GPU or MIG instance. A GPU shared by several pods has a series
 * per pod with the same values, so the values are the largest and the pods are collected.
 */
export const readingsOf = (
  exporter: GpuExporterDefinition,
  samples: Iterable<LabelledSample>,
  at: number,
  source: { readonly node?: string; readonly exporterPod?: string } = {},
): GpuReading[] => {
  const families = familyByName(exporter);
  const builders = new Map<string, Builder>();

  for (const { name, labels, value } of samples) {
    const family = families.get(name);

    if (!family || !Number.isFinite(value)) continue;

    const node = source.node ?? firstLabel(labels, exporter.labels.node);
    const key = gpuKeyOf(exporter, labels, node);
    let builder = builders.get(key);

    if (!builder) {
      const migInstance = firstLabel(labels, exporter.labels.migInstance);
      const migProfile = firstLabel(labels, exporter.labels.migProfile);

      builder = {
        key,
        node,
        uuid: firstLabel(labels, exporter.labels.uuid),
        index: firstLabel(labels, exporter.labels.index),
        model: firstLabel(labels, exporter.labels.model),
        ...(migInstance ? { mig: { instance: migInstance, ...(migProfile ? { profile: migProfile } : {}) } } : {}),
        pods: new Map(),
        values: {},
      };
      builders.set(key, builder);
    }

    const scaled = value * family.scale;
    const previous = builder.values[family.metric];

    builder.values[family.metric] = previous === undefined ? scaled : Math.max(previous, scaled);

    const pod = firstLabel(labels, exporter.labels.pod);
    const namespace = firstLabel(labels, exporter.labels.namespace);

    if (pod && namespace) {
      const container = firstLabel(labels, exporter.labels.container);

      builder.pods.set(`${namespace}/${pod}`, { namespace, name: pod, ...(container ? { container } : {}) });
    }
  }

  return [...builders.values()].map(({ pods, ...builder }) => ({
    ...builder,
    ...(source.exporterPod ? { exporterPod: source.exporterPod } : {}),
    pods: [...pods.values()],
    at,
  }));
};

/** The catalog metrics none of the readings has: not collected by the exporter, or not reported yet. */
export const missingMetricsOf = (readings: readonly GpuReading[]): GpuMetricId[] =>
  gpuMetricIds.filter((id) => !readings.some(({ values }) => values[id] !== undefined));

/** Whether the exporter labels GPUs with the pods that use them: only knowable when some GPU is in use. */
export const podMappingOf = (readings: readonly GpuReading[]): "present" | "absent" =>
  readings.some(({ pods }) => pods.length > 0) ? "present" : "absent";
