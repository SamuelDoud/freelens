/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { dcgmExporter } from "../common/exporters";
import { PrometheusGpuSource } from "./prometheus-source";

import type { PrometheusQuery } from "./prometheus-source";

const vector = (result: { metric: Record<string, string>; value: number }[]) => ({
  status: "success",
  data: { resultType: "vector", result: result.map(({ metric, value }) => ({ metric, value: [0, String(value)] })) },
});

const gpu = { UUID: "GPU-1", gpu: "0", k8s_node_name: "gpu-a", Hostname: "gpu-a" };

/** A Prometheus with the 4.5 names, answering by what the query asks. */
const fakePrometheus =
  (answers: { idle?: object[]; queries?: string[] } = {}): PrometheusQuery =>
  async (query) => {
    answers.queries?.push(query);

    if (query.startsWith("count by (__name__)")) {
      return vector(
        ["DCGM_FI_DEV_GPU_UTIL", "DCGM_FI_DEV_FB_USED", "DCGM_FI_DEV_FB_FREE", "DCGM_FI_DEV_ROW_REMAP_FAILURE"].map(
          (name) => ({ metric: { __name__: name }, value: 1 }),
        ),
      );
    }

    if (query.startsWith("topk(5,"))
      return vector([{ metric: { __name__: "DCGM_FI_DEV_GPU_UTIL", ...gpu }, value: 0 }]);
    if (query.includes("bottomk(")) return { data: { result: answers.idle ?? [] } };

    return vector([]);
  };

const source = (query: PrometheusQuery, target = async () => ({ path: "monitoring/services/prometheus:9090" })) =>
  new PrometheusGpuSource({ exporter: dcgmExporter, target, query, now: () => 0 });

describe("the cluster's Prometheus as a GPU source", () => {
  it("learns which names it holds and which label names the node", async () => {
    const schema = await source(fakePrometheus()).schema();

    expect(schema).toMatchObject({ nodeLabel: "k8s_node_name", matchers: [] });
    expect("present" in schema && [...schema.present]).toContain("DCGM_FI_DEV_GPU_UTIL");
  });

  it("says there is no Prometheus, and how to choose one", async () => {
    const schema = await source(fakePrometheus(), async () => {
      throw new Error("No Prometheus service found");
    }).schema();

    expect(schema).toMatchObject({ reason: "not-found" });
    expect("message" in schema && schema.message).toContain("Cluster Settings → Metrics");
  });

  it("offers the Service proxy grant when the API server refuses the query", async () => {
    const schema = await source(async () => {
      throw Object.assign(new Error("forbidden"), { statusCode: 403 });
    }).schema();

    expect(schema).toMatchObject({ reason: "forbidden" });
    expect("fix" in schema && schema.fix?.text).toContain("namespace: monitoring");
  });

  it("asks for the schema once in half an hour", async () => {
    const queries: string[] = [];
    const gpus = source(fakePrometheus({ queries }));

    await gpus.schema();
    await gpus.schema();

    expect(queries.filter((query) => query.startsWith("count by"))).toHaveLength(1);
  });

  it("answers the checks with one query each, and says what it cannot answer", async () => {
    const queries: string[] = [];
    const idle = [
      { metric: { ...gpu, m: "busy", pod: "inference", namespace: "ml" }, value: [0, "0"] },
      { metric: { ...gpu, m: "fbUsed" }, value: [0, "1000"] },
    ];
    const gpus = source(fakePrometheus({ idle, queries }));
    const schema = await gpus.schema();

    if ("reason" in schema) throw new Error("no schema");

    queries.length = 0;

    const signals = await gpus.signals(schema, { thresholdPercent: 5, windowMinutes: 60 });

    expect(queries).toHaveLength(2);
    expect(signals.notCollected).toEqual(["xid", "throttle"]);
    expect(signals.idle).toEqual([
      {
        node: "gpu-a",
        uuid: "GPU-1",
        index: "0",
        pods: [{ namespace: "ml", name: "inference" }],
        maxBusy: 0,
        fbUsed: 1000,
      },
    ]);
    expect(signals.memory).toEqual([]);
  });
});
