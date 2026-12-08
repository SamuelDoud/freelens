/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { dimensionKey } from "../engine/reduction";

import type { StoredMetric } from "../engine/series-store";

/** The points of one series of a history answer, by time. */
export interface PointSeries {
  readonly dimensions: Readonly<Record<string, string>>;
  readonly points: Map<number, number>;
}

/** Collects the series of one metric of a history answer, adding values that fall on the same key and time. */
export class SeriesCollector {
  readonly series = new Map<string, PointSeries>();

  add(dimensions: Readonly<Record<string, string>>, time: number, value: number, combine: "sum" | "max" = "sum") {
    if (!Number.isFinite(value)) return;

    const key = dimensionKey(dimensions);
    let series = this.series.get(key);

    if (!series) {
      series = { dimensions: key === "" ? {} : dimensions, points: new Map() };
      this.series.set(key, series);
    }

    const known = series.points.get(time);

    series.points.set(time, known === undefined ? value : combine === "sum" ? known + value : Math.max(known, value));
  }

  /** Adds a total made of the series, when there is none: summed, or the largest at each time. */
  withTotal(combine: "sum" | "max"): this {
    if (this.series.has("")) return this;

    for (const series of [...this.series.values()]) {
      for (const [time, value] of series.points) this.add({}, time, value, combine);
    }

    return this;
  }

  isEmpty() {
    return this.series.size === 0;
  }

  /** The series aligned on the times any of them has, as the engine keeps them. */
  stored(): StoredMetric {
    const times = [...new Set([...this.series.values()].flatMap(({ points }) => [...points.keys()]))].sort(
      (left, right) => left - right,
    );

    return {
      times,
      series: new Map(
        [...this.series].map(([key, { dimensions, points }]) => [
          key,
          { dimensions, values: times.map((time) => points.get(time) ?? Number.NaN) },
        ]),
      ),
    };
  }
}
