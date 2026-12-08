/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { LabelFilter } from "../../common/provider";

/**
 * What to keep of one metric family: the samples that pass the filter, summed (or maxed) by the
 * labels of the dimensions. Everything else of the family is dropped while parsing, so that a
 * family of tens of thousands of series becomes a few dozen numbers.
 */
export interface ReductionSpec {
  readonly id: string;
  /** Candidate family names, newest first: the first that has samples is reduced. */
  readonly families: readonly string[];
  readonly type: "counter" | "gauge" | "histogram";
  /** Dimension name, then the labels whose non-empty values are joined with dots to give its value. */
  readonly dimensions: readonly (readonly [string, readonly string[]])[];
  readonly filter: readonly LabelFilter[];
  /** For a ratio: also sum the samples that pass these filters. */
  readonly numerator?: readonly LabelFilter[];
  readonly aggregate: "sum" | "max";
}

/** One combination of dimension values of a reduced family. */
export interface ReducedSeries {
  readonly dimensions: Readonly<Record<string, string>>;
  readonly value: number;
  readonly numerator?: number;
  /** Histograms: cumulative counts by upper bound, sorted by bound. */
  readonly buckets?: readonly (readonly [number, number])[];
}

export interface ReducedFamily {
  /** The candidate name that had samples. */
  readonly family: string;
  /** By the key of the dimension values; the key "" sums every sample, whatever its dimensions. */
  readonly series: Readonly<Record<string, ReducedSeries>>;
}

export interface ReducedSample {
  /** By the spec's id; a spec none of whose families had samples is missing. */
  readonly families: Readonly<Record<string, ReducedFamily>>;
  /** The API server instance's start time, which tells replicas apart. */
  readonly processStartTime?: number;
  /** The families of the specs whose HELP says they are deprecated. */
  readonly deprecated: readonly string[];
  readonly lines: number;
  readonly bytes: number;
}

/** The key of a set of dimension values; "" is the total. */
export const dimensionKey = (dimensions: Readonly<Record<string, string>>): string =>
  Object.keys(dimensions)
    .sort()
    .map((name) => `${name}=${dimensions[name]}`)
    .join(",");

const compiled = new WeakMap<LabelFilter, RegExp>();

const patternOf = (filter: LabelFilter) => {
  let pattern = compiled.get(filter);

  if (!pattern) {
    pattern = new RegExp(`^(?:${filter.pattern})$`);
    compiled.set(filter, pattern);
  }

  return pattern;
};

export const passesFilters = (
  labels: Readonly<Record<string, string>>,
  filters: readonly LabelFilter[] | undefined,
): boolean =>
  !filters ||
  filters.every((filter) => {
    const value = labels[filter.label] ?? "";

    return (
      (!filter.in || filter.in.includes(value)) &&
      (!filter.notIn || !filter.notIn.includes(value)) &&
      (filter.pattern === undefined || patternOf(filter).test(value))
    );
  });
