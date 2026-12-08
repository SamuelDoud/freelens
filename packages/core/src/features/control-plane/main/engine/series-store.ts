/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CatalogId } from "../../common/catalog";
import type { SeriesPoint, StatusCheck } from "../../common/summary";
import type { DerivedPoint } from "./derive";

export interface StoredSeries {
  readonly dimensions: Readonly<Record<string, string>>;
  /** Aligned with the metric's times; NaN where the sample had no value. */
  readonly values: number[];
}

export interface StoredMetric {
  readonly times: number[];
  readonly series: Map<string, StoredSeries>;
  checks?: readonly StatusCheck[];
}

export interface SeriesStoreLimits {
  /** How far back the buffers reach. */
  readonly retentionMs: number;
  /** The most samples a metric keeps, whatever the interval. */
  readonly maxSamples: number;
  /** The most series of all metrics together; new series past it are dropped. */
  readonly maxSeries: number;
}

export const defaultStoreLimits: SeriesStoreLimits = {
  retentionMs: 15 * 60_000,
  maxSamples: 120,
  maxSeries: 2_000,
};

/** The live ring buffers of one cluster: columnar, so all series of a metric share its sample times. */
export class SeriesStore {
  private readonly metrics = new Map<CatalogId, StoredMetric>();
  private seriesCount = 0;
  /** Series refused because the store was full, since it was cleared. */
  dropped = 0;

  constructor(private readonly limits: SeriesStoreLimits = defaultStoreLimits) {}

  append(id: CatalogId, time: number, values: ReadonlyMap<string, DerivedPoint>, checks?: readonly StatusCheck[]) {
    let metric = this.metrics.get(id);

    if (!metric) {
      metric = { times: [], series: new Map() };
      this.metrics.set(id, metric);
    }

    const filled = metric.times.length;

    metric.times.push(time);

    if (checks) {
      metric.checks = checks;
    }

    for (const [key, series] of metric.series) {
      series.values.push(values.get(key)?.value ?? Number.NaN);
    }

    for (const [key, point] of values) {
      if (metric.series.has(key)) {
        continue;
      }

      if (this.seriesCount >= this.limits.maxSeries) {
        this.dropped += 1;
        continue;
      }

      const history = new Array<number>(filled).fill(Number.NaN);

      history.push(point.value);
      metric.series.set(key, { dimensions: point.dimensions, values: history });
      this.seriesCount += 1;
    }

    this.trim(metric, time);
  }

  get(id: CatalogId): StoredMetric | undefined {
    return this.metrics.get(id);
  }

  /** The newest sample time of any metric. */
  lastTime(): number | undefined {
    let last: number | undefined;

    for (const metric of this.metrics.values()) {
      const time = metric.times.at(-1);

      if (time !== undefined && (last === undefined || time > last)) {
        last = time;
      }
    }

    return last;
  }

  get size() {
    return this.seriesCount;
  }

  clear() {
    this.metrics.clear();
    this.seriesCount = 0;
    this.dropped = 0;
  }

  private trim(metric: StoredMetric, now: number) {
    let remove = 0;

    while (
      remove < metric.times.length &&
      (metric.times.length - remove > this.limits.maxSamples || metric.times[remove] < now - this.limits.retentionMs)
    ) {
      remove += 1;
    }

    if (remove === 0) {
      return;
    }

    metric.times.splice(0, remove);

    for (const [key, series] of metric.series) {
      series.values.splice(0, remove);

      if (series.values.every(Number.isNaN)) {
        metric.series.delete(key);
        this.seriesCount -= 1;
      }
    }
  }
}

/** The points of a series in time order, without the samples where it had no value. */
export const pointsOf = (times: readonly number[], values: readonly number[]): SeriesPoint[] => {
  const points: SeriesPoint[] = [];

  for (let index = 0; index < times.length; index += 1) {
    if (!Number.isNaN(values[index])) {
      points.push([times[index], values[index]]);
    }
  }

  return points;
};

/**
 * At most `maxPoints` points: each bucket of consecutive points keeps its smallest and its largest,
 * in time order, so a spike survives where an average would flatten it.
 */
export const downsampleMinMax = (points: readonly SeriesPoint[], maxPoints: number): SeriesPoint[] => {
  if (points.length <= maxPoints) {
    return [...points];
  }

  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const size = points.length / buckets;
  const result: SeriesPoint[] = [];

  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = Math.floor(bucket * size);
    const end = Math.min(points.length, Math.floor((bucket + 1) * size));
    let min = start;
    let max = start;

    for (let index = start + 1; index < end; index += 1) {
      if (points[index][1] < points[min][1]) min = index;
      if (points[index][1] > points[max][1]) max = index;
    }

    if (min === max) {
      result.push(points[min]);
    } else {
      result.push(points[Math.min(min, max)], points[Math.max(min, max)]);
    }
  }

  return result;
};
