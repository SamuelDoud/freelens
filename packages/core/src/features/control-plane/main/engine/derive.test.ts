/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { apiserverSource } from "../../providers/generic/common/generic-mappings";
import { derivePromValues, histogramQuantile, promTargetsOf } from "./derive";
import { reducePrometheusText } from "./prometheus-reducer";

const targets = promTargetsOf(apiserverSource);
const target = (id: string) => targets.find(({ catalogId }) => catalogId === id)!;

const sample = (lines: string[]) =>
  reducePrometheusText(
    lines.join("\n"),
    targets.map(({ spec }) => spec),
  );

describe("histogramQuantile", () => {
  it("interpolates in the bucket the rank falls in, as Prometheus does", () => {
    const buckets = [
      [0.1, 50],
      [0.5, 90],
      [1, 100],
      [Number.POSITIVE_INFINITY, 100],
    ] as const;

    expect(histogramQuantile(0.5, buckets)).toBeCloseTo(0.1);
    expect(histogramQuantile(0.7, buckets)).toBeCloseTo(0.3);
    expect(histogramQuantile(0.99, buckets)).toBeCloseTo(0.95);
  });

  it("gives the largest finite bound for a rank in +Inf, and nothing for an empty histogram", () => {
    expect(
      histogramQuantile(0.99, [
        [1, 10],
        [Number.POSITIVE_INFINITY, 100],
      ]),
    ).toBe(1);
    expect(histogramQuantile(0.5, [[Number.POSITIVE_INFINITY, 0]])).toBeUndefined();
  });
});

describe("derivePromValues", () => {
  const first = sample([
    'apiserver_request_total{code="200",verb="GET"} 100',
    'apiserver_request_total{code="500",verb="GET"} 0',
    'apiserver_request_total{code="429",verb="LIST"} 10',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="0.1"} 0',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="1"} 0',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="+Inf"} 0',
  ]);
  const second = sample([
    'apiserver_request_total{code="200",verb="GET"} 190',
    'apiserver_request_total{code="500",verb="GET"} 10',
    'apiserver_request_total{code="429",verb="LIST"} 25',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="0.1"} 90',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="1"} 100',
    'apiserver_request_duration_seconds_bucket{verb="GET",le="+Inf"} 100',
  ]);
  const derive = (id: string) =>
    derivePromValues(target(id), second.families[`apiserver:${id}`], first.families[`apiserver:${id}`], 10);

  it("turns counters into rates per second", () => {
    const rates = derive("apiserver.requestRate");

    expect(rates.get("")!.value).toBeCloseTo(11.5);
    expect(rates.get("codeClass=5xx,verb=GET")!.value).toBeCloseTo(1);
    expect(derive("apiserver.throttleRate").get("")!.value).toBeCloseTo(1.5);
  });

  it("computes the 5xx share of the requests in the interval", () => {
    const ratios = derive("apiserver.errorRatio");

    expect(ratios.get("verb=GET")!.value).toBeCloseTo(0.1);
    expect(ratios.get("")!.value).toBeCloseTo(10 / 115);
  });

  it("takes quantiles of the requests of the interval only", () => {
    expect(derive("apiserver.latencyP99").get("verb=GET")!.value).toBeCloseTo(0.91);
  });

  it("leaves out a key whose counter went down, which a restart does", () => {
    const restarted = derivePromValues(
      target("apiserver.requestRate"),
      first.families["apiserver:apiserver.requestRate"],
      second.families["apiserver:apiserver.requestRate"],
      10,
    );

    expect(restarted.size).toBe(0);
  });
});
