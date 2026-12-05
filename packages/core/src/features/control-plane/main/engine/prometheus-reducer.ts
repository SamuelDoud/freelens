/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { normalizeDimension } from "../../common/dimensions";
import { dimensionKey, passesFilters } from "./reduction";

import type { ReducedFamily, ReducedSample, ReducedSeries, ReductionSpec } from "./reduction";

interface Accumulator {
  dimensions: Record<string, string>;
  value: number;
  numerator: number;
  buckets?: Map<number, number>;
}

interface Target {
  readonly spec: ReductionSpec;
  readonly candidate: number;
  readonly accumulators: Map<string, Accumulator>;
  /** Whether any line of the family was seen, kept or not: a filter that keeps nothing means zero. */
  seen: boolean;
}

const space = 32;
const openBrace = 123;
const hash = 35;

const parseNumber = (token: string): number => {
  if (token === "+Inf" || token === "Inf") return Number.POSITIVE_INFINITY;
  if (token === "-Inf") return Number.NEGATIVE_INFINITY;

  return Number(token);
};

/** Parses `{name="value",…}` from `start`, the index of the brace; returns the labels and the index after `}`. */
const parseLabels = (line: string, start: number): [Record<string, string>, number] => {
  const labels: Record<string, string> = {};
  let index = start + 1;

  while (index < line.length) {
    let code = line.charCodeAt(index);

    while (code === space || code === 44 /* , */) {
      index += 1;
      code = line.charCodeAt(index);
    }

    if (code === 125 /* } */) {
      return [labels, index + 1];
    }

    const equals = line.indexOf("=", index);

    if (equals < 0 || line.charCodeAt(equals + 1) !== 34 /* " */) {
      break;
    }

    const name = line.slice(index, equals).trim();
    let value = "";
    let cursor = equals + 2;
    let chunkStart = cursor;

    for (; cursor < line.length; cursor += 1) {
      const char = line.charCodeAt(cursor);

      if (char === 92 /* \ */) {
        value += line.slice(chunkStart, cursor);
        const next = line[cursor + 1];

        value += next === "n" ? "\n" : next;
        cursor += 1;
        chunkStart = cursor + 1;
      } else if (char === 34) {
        break;
      }
    }

    value += line.slice(chunkStart, cursor);
    labels[name] = value;
    index = cursor + 1;
  }

  return [labels, line.length];
};

const deprecatedHelp = /\(Deprecated since|\[DEPRECATED/;

/**
 * Reduces Prometheus text exposition, fed in chunks, to the families some mapping names. A line
 * of another family costs only the scan to the end of its name.
 */
export class PrometheusReducer {
  private remainder = "";
  private readonly targetsByName = new Map<string, Target[]>();
  private readonly familyNames = new Set<string>();
  private readonly targets: Target[] = [];
  private readonly deprecated = new Set<string>();
  private processStartTime: number | undefined;
  private lines = 0;
  private bytes = 0;

  constructor(private readonly specs: readonly ReductionSpec[]) {
    for (const spec of specs) {
      spec.families.forEach((family, candidate) => {
        const target: Target = { spec, candidate, accumulators: new Map(), seen: false };
        const sampleName = spec.type === "histogram" ? `${family}_bucket` : family;
        const targets = this.targetsByName.get(sampleName);

        this.familyNames.add(family);
        this.targets.push(target);

        if (targets) {
          targets.push(target);
        } else {
          this.targetsByName.set(sampleName, [target]);
        }
      });
    }
  }

  push(text: string): void {
    this.bytes += text.length;

    const lines = (this.remainder + text).split("\n");

    this.remainder = lines.pop() ?? "";

    for (const line of lines) {
      this.line(line);
    }
  }

  end(): ReducedSample {
    if (this.remainder) {
      this.line(this.remainder);
      this.remainder = "";
    }

    const families: Record<string, ReducedFamily> = {};

    for (const spec of this.specs) {
      const found = this.targets
        .filter((target) => target.spec === spec && target.seen)
        .sort((left, right) => left.candidate - right.candidate)[0];

      if (found) {
        const series = Object.fromEntries(
          [...found.accumulators].map(([key, accumulator]) => [key, toSeries(accumulator)]),
        );

        families[spec.id] = {
          family: spec.families[found.candidate],
          series: found.accumulators.size > 0 ? series : { "": emptySeries(spec) },
        };
      }
    }

    return {
      families,
      processStartTime: this.processStartTime,
      deprecated: [...this.deprecated],
      lines: this.lines,
      bytes: this.bytes,
    };
  }

  private line(rawLine: string): void {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (line.length === 0) {
      return;
    }

    this.lines += 1;

    if (line.charCodeAt(0) === hash) {
      if (line.startsWith("# HELP ")) {
        const nameEnd = line.indexOf(" ", 7);
        const name = line.slice(7, nameEnd < 0 ? undefined : nameEnd);

        if (this.familyNames.has(name) && deprecatedHelp.test(line)) {
          this.deprecated.add(name);
        }
      }

      return;
    }

    let nameEnd = 0;

    while (nameEnd < line.length) {
      const code = line.charCodeAt(nameEnd);

      if (code === openBrace || code === space) break;
      nameEnd += 1;
    }

    const name = line.slice(0, nameEnd);
    const targets = this.targetsByName.get(name);

    if (!targets && name !== "process_start_time_seconds") {
      return;
    }

    const [labels, labelsEnd] =
      line.charCodeAt(nameEnd) === openBrace ? parseLabels(line, nameEnd) : [{} as Record<string, string>, nameEnd];
    const valueStart = labelsEnd + (line.charCodeAt(labelsEnd) === space ? 1 : 0);
    const valueEnd = line.indexOf(" ", valueStart);
    const value = parseNumber(line.slice(valueStart, valueEnd < 0 ? undefined : valueEnd).trim());

    if (Number.isNaN(value)) {
      return;
    }

    if (!targets) {
      this.processStartTime = value;

      return;
    }

    for (const target of targets) {
      this.accumulate(target, labels, value);
    }
  }

  private accumulate(target: Target, labels: Record<string, string>, value: number) {
    const { spec } = target;

    target.seen = true;

    if (value < 0 || !passesFilters(labels, spec.filter)) {
      return;
    }

    const dimensions: Record<string, string> = {};

    for (const [dimension, labelNames] of spec.dimensions) {
      dimensions[dimension] = normalizeDimension(
        dimension,
        labelNames
          .map((labelName) => labels[labelName] ?? "")
          .filter(Boolean)
          .join("."),
      );
    }

    const isNumerator = spec.numerator ? passesFilters(labels, spec.numerator) : false;
    const bound = spec.type === "histogram" ? parseNumber(labels.le ?? "") : undefined;

    if (bound !== undefined && Number.isNaN(bound)) {
      return;
    }

    for (const key of spec.dimensions.length > 0 ? ["", dimensionKey(dimensions)] : [""]) {
      let accumulator = target.accumulators.get(key);

      if (!accumulator) {
        accumulator = {
          dimensions: key === "" ? {} : dimensions,
          value: spec.aggregate === "max" ? Number.NEGATIVE_INFINITY : 0,
          numerator: 0,
          buckets: bound === undefined ? undefined : new Map(),
        };
        target.accumulators.set(key, accumulator);
      }

      if (bound !== undefined) {
        accumulator.buckets!.set(bound, (accumulator.buckets!.get(bound) ?? 0) + value);
      } else if (spec.aggregate === "max") {
        accumulator.value = Math.max(accumulator.value, value);
      } else {
        accumulator.value += value;

        if (isNumerator) {
          accumulator.numerator += value;
        }
      }
    }
  }
}

const emptySeries = (spec: ReductionSpec): ReducedSeries =>
  spec.type === "histogram" ? { dimensions: {}, value: 0, buckets: [] } : { dimensions: {}, value: 0 };

const toSeries = (accumulator: Accumulator): ReducedSeries => {
  if (accumulator.buckets) {
    const buckets = [...accumulator.buckets].sort(([left], [right]) => left - right);

    return { dimensions: accumulator.dimensions, value: buckets.at(-1)?.[1] ?? 0, buckets };
  }

  return {
    dimensions: accumulator.dimensions,
    value: accumulator.value,
    ...(accumulator.numerator > 0 ? { numerator: accumulator.numerator } : {}),
  };
};

/** Reduces a whole text at once; the engine streams it through a worker instead. */
export const reducePrometheusText = (text: string, specs: readonly ReductionSpec[]): ReducedSample => {
  const reducer = new PrometheusReducer(specs);

  reducer.push(text);

  return reducer.end();
};
