/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { PrometheusReducer, reducePrometheusText } from "./prometheus-reducer";

import type { ReductionSpec } from "./reduction";

const requests: ReductionSpec = {
  id: "requests",
  families: ["apiserver_request_total"],
  type: "counter",
  dimensions: [
    ["verb", ["verb"]],
    ["codeClass", ["code"]],
  ],
  filter: [],
  numerator: [{ label: "code", pattern: "5\\d\\d" }],
  aggregate: "sum",
};

const text = `# HELP apiserver_request_total [STABLE] Counter of apiserver requests
# TYPE apiserver_request_total counter
apiserver_request_total{code="200",resource="pods",verb="get"} 10
apiserver_request_total{code="201",resource="pods",verb="POST"} 4
apiserver_request_total{code="503",resource="pods",verb="GET"} 2
apiserver_request_total{code="429",resource="nodes",verb="LIST"} 1
other_family{verb="GET"} 1000
process_start_time_seconds 1.7e+09
`;

describe("PrometheusReducer", () => {
  it("sums the kept family by normalized dimensions, with the total under the empty key", () => {
    const sample = reducePrometheusText(text, [requests]);
    const series = sample.families.requests.series;

    expect(sample.processStartTime).toBe(1.7e9);
    expect(series[""]).toEqual({ dimensions: {}, value: 17, numerator: 2 });
    expect(series["codeClass=2xx,verb=GET"]).toEqual({ dimensions: { verb: "GET", codeClass: "2xx" }, value: 10 });
    expect(series["codeClass=5xx,verb=GET"].numerator).toBe(2);
    expect(series["codeClass=429,verb=LIST"].value).toBe(1);
  });

  it("gives the same result whatever the chunk boundaries", () => {
    const reducer = new PrometheusReducer([requests]);

    for (let index = 0; index < text.length; index += 7) {
      reducer.push(text.slice(index, index + 7));
    }

    expect(reducer.end().families).toEqual(reducePrometheusText(text, [requests]).families);
  });

  it("reads the first candidate family that has samples", () => {
    const spec: ReductionSpec = {
      id: "objects",
      families: ["apiserver_resource_objects", "apiserver_storage_objects"],
      type: "gauge",
      dimensions: [["resource", ["resource", "group"]]],
      filter: [],
      aggregate: "sum",
    };
    const sample = reducePrometheusText(
      [
        "# HELP apiserver_storage_objects [STABLE] (Deprecated since 1.34.0) Number of stored objects",
        'apiserver_storage_objects{resource="deployments.apps"} 3',
        'apiserver_storage_objects{resource="pods"} -1',
      ].join("\n"),
      [spec],
    );

    expect(sample.families.objects.family).toBe("apiserver_storage_objects");
    expect(sample.families.objects.series[""].value).toBe(3);
    expect(sample.deprecated).toEqual(["apiserver_storage_objects"]);

    const newer = reducePrometheusText(
      'apiserver_resource_objects{group="apps",resource="deployments"} 5\napiserver_storage_objects{resource="pods"} 9',
      [spec],
    );

    expect(newer.families.objects.family).toBe("apiserver_resource_objects");
    expect(newer.families.objects.series["resource=deployments.apps"].value).toBe(5);
  });

  it("keeps histogram buckets by bound, without the le label among the dimensions", () => {
    const spec: ReductionSpec = {
      id: "latency",
      families: ["apiserver_request_duration_seconds"],
      type: "histogram",
      dimensions: [["verb", ["verb"]]],
      filter: [{ label: "verb", notIn: ["WATCH"] }],
      aggregate: "sum",
    };
    const sample = reducePrometheusText(
      [
        'apiserver_request_duration_seconds_bucket{verb="GET",le="0.1"} 5',
        'apiserver_request_duration_seconds_bucket{verb="GET",le="+Inf"} 6',
        'apiserver_request_duration_seconds_bucket{verb="WATCH",le="0.1"} 100',
        'apiserver_request_duration_seconds_bucket{verb="LIST",le="0.1"} 1',
        'apiserver_request_duration_seconds_bucket{verb="LIST",le="+Inf"} 2',
        'apiserver_request_duration_seconds_sum{verb="GET"} 1.5',
      ].join("\n"),
      [spec],
    );

    expect(sample.families.latency.series["verb=GET"].buckets).toEqual([
      [0.1, 5],
      [Number.POSITIVE_INFINITY, 6],
    ]);
    expect(sample.families.latency.series[""].buckets).toEqual([
      [0.1, 6],
      [Number.POSITIVE_INFINITY, 8],
    ]);
  });

  it("reads escaped label values and keeps the largest value for a max aggregate", () => {
    const spec: ReductionSpec = {
      id: "size",
      families: ["etcd_db_total_size_in_bytes"],
      type: "gauge",
      dimensions: [],
      filter: [{ label: "endpoint", pattern: "http.*" }],
      aggregate: "max",
    };
    const sample = reducePrometheusText(
      [
        'etcd_db_total_size_in_bytes{endpoint="http://a\\"b"} 10',
        'etcd_db_total_size_in_bytes{endpoint="https://c"} 30',
        'etcd_db_total_size_in_bytes{endpoint="unix:x"} 99',
      ].join("\r\n"),
      [spec],
    );

    expect(sample.families.size.series[""].value).toBe(30);
  });
});
