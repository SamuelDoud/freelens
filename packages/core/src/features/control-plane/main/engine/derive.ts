/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalogEntry } from "../../common/catalog";

import type { CatalogId } from "../../common/catalog";
import type { PromMapping, SourceDefinition } from "../../common/provider";
import type { ReducedFamily, ReducedSeries, ReductionSpec } from "./reduction";

/** A catalog metric a Prometheus source maps, with what the reducer keeps of it. */
export interface PromTarget {
  readonly catalogId: CatalogId;
  readonly mapping: PromMapping;
  readonly spec: ReductionSpec;
  /** Rates are per second; a catalog unit of `/h` multiplies them. */
  readonly scale: number;
}

export const promTargetsOf = (source: SourceDefinition): PromTarget[] =>
  Object.entries(source.mappings).flatMap(([catalogId, mapping]) => {
    if (mapping?.kind !== "prom") {
      return [];
    }

    const entry = catalogEntry(catalogId as CatalogId);
    const spec: ReductionSpec = {
      id: `${source.id}:${catalogId}`,
      families: mapping.families,
      type: mapping.derive === "gauge" ? "gauge" : mapping.derive === "quantile" ? "histogram" : "counter",
      dimensions: Object.entries(mapping.dimensions ?? {}).map(
        ([dimension, labels]) => [dimension, typeof labels === "string" ? [labels] : labels!] as const,
      ),
      filter: mapping.filter ?? [],
      numerator: mapping.numerator,
      aggregate: mapping.aggregate ?? "sum",
    };

    return [{ catalogId: catalogId as CatalogId, mapping, spec, scale: entry.unit === "/h" ? 3600 : 1 }];
  });

export interface DerivedPoint {
  readonly dimensions: Readonly<Record<string, string>>;
  readonly value: number;
}

/**
 * The quantile of a histogram, from cumulative counts by upper bound, by linear interpolation in
 * the bucket the rank falls in, as Prometheus's `histogram_quantile` does. A rank in the +Inf
 * bucket gives the largest finite bound. Undefined when the histogram counted nothing.
 */
export const histogramQuantile = (quantile: number, buckets: readonly (readonly [number, number])[]) => {
  const total = buckets.at(-1)?.[1] ?? 0;

  if (total <= 0) {
    return undefined;
  }

  const rank = quantile * total;
  let previousBound = 0;
  let previousCount = 0;

  for (const [bound, count] of buckets) {
    if (count >= rank) {
      if (bound === Number.POSITIVE_INFINITY) {
        return previousBound;
      }

      const inBucket = count - previousCount;

      return inBucket <= 0 ? bound : previousBound + ((bound - previousBound) * (rank - previousCount)) / inBucket;
    }

    previousBound = bound;
    previousCount = count;
  }

  return previousBound;
};

const bucketDeltas = (current: ReducedSeries, previous: ReducedSeries | undefined) => {
  if (!current.buckets || !previous?.buckets) {
    return undefined;
  }

  const before = new Map(previous.buckets);
  const deltas: [number, number][] = [];

  for (const [bound, count] of current.buckets) {
    const delta = count - (before.get(bound) ?? 0);

    if (delta < 0) {
      return undefined;
    }

    deltas.push([bound, delta]);
  }

  return deltas;
};

/**
 * The values of one catalog metric from the reduced family of this sample and, for a rate, a ratio
 * or a quantile, of the previous sample of the same API server, `seconds` earlier. A key whose
 * counter went down (a restart) or that has no earlier value is left out.
 */
export const derivePromValues = (
  target: PromTarget,
  current: ReducedFamily,
  previous: ReducedFamily | undefined,
  seconds: number,
): Map<string, DerivedPoint> => {
  const values = new Map<string, DerivedPoint>();
  const { mapping, scale } = target;

  for (const [key, series] of Object.entries(current.series)) {
    const before = previous?.family === current.family ? previous.series[key] : undefined;
    let value: number | undefined;

    switch (mapping.derive) {
      case "gauge":
        value = series.value;
        break;
      case "rate":
        if (before && seconds > 0 && series.value >= before.value) {
          value = ((series.value - before.value) / seconds) * scale;
        }
        break;
      case "ratio": {
        const all = before ? series.value - before.value : -1;
        const part = before ? (series.numerator ?? 0) - (before.numerator ?? 0) : -1;

        if (all > 0 && part >= 0) {
          value = part / all;
        } else if (all === 0) {
          value = 0;
        }
        break;
      }
      case "quantile": {
        const deltas = bucketDeltas(series, before);

        value = deltas ? histogramQuantile(mapping.quantile ?? 0.99, deltas) : undefined;
        break;
      }
    }

    if (value !== undefined && Number.isFinite(value)) {
      values.set(key, { dimensions: series.dimensions, value });
    }
  }

  return values;
};

/** Whether a mapping needs two samples of the same API server for a value. */
export const needsTwoSamples = (mapping: PromMapping) => mapping.derive !== "gauge";
