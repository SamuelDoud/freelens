/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { reducePrometheusText } from "../../control-plane/main/engine/prometheus-reducer";
import { reduceStreamInProcess } from "../../control-plane/main/engine/reduce-stream";
import { gpuMetricIds } from "../common/catalog";
import { dcgmExporter, gpuExporters } from "../common/exporters";
import { missingMetricsOf, readingsOf } from "../common/readings";
import {
  ExporterGpuSource,
  exporterConcurrency,
  exporterSourceState,
  maxExportersPerRound,
  reductionSpecsOf,
  samplesOfReduction,
} from "./exporter-source";

import type { FetchResponse } from "@freelensapp/json-api";

import type { GpuExporterTarget } from "../common/view";

const fixture = (name: string) => readFileSync(join(__dirname, "../__fixtures__", name), "utf8");

const readingsOfText = (text: string) =>
  readingsOf(dcgmExporter, samplesOfReduction(reducePrometheusText(text, reductionSpecsOf(dcgmExporter))), 1000, {
    node: "gpu-node",
    exporterPod: "gpu-operator/exporter",
  });

const mib = 1024 * 1024;

describe("the DCGM exporter's text", () => {
  it("gives one reading per GPU, in the catalog's units, with the pod the exporter names (4.5 names)", () => {
    const [reading, ...rest] = readingsOfText(fixture("dcgm-4.5-in-use.prom"));

    expect(rest).toEqual([]);
    expect(reading).toMatchObject({
      key: "GPU-00000000-0000-4000-8000-00000000000a",
      node: "gpu-node",
      index: "0",
      model: "NVIDIA RTX PRO 4000 Blackwell SFF Edition",
      exporterPod: "gpu-operator/exporter",
      pods: [{ namespace: "ml", name: "inference-7d9f4c-x2k8q", container: "server" }],
    });
    expect(reading.values).toMatchObject({
      util: 0,
      engineActive: 0,
      fbUsed: 22933 * mib,
      fbFree: 1055 * mib,
      fbReserved: 478 * mib,
      temp: 36,
      smClock: 180,
      rowRemapFailed: 0,
    });
  });

  it("says what the GPU Operator's default collectors leave out", () => {
    const missing = missingMetricsOf(readingsOfText(fixture("dcgm-4.5-idle.prom")));

    expect(missing).toEqual(expect.arrayContaining(["xid", "eccDbe", "throttleReasons", "powerLimit"]));
    expect(missing).not.toContain("util");
  });

  it("reads the 4.9 names with their units, MIG instances apart, a GPU shared by two pods once, and _total counters", () => {
    const readings = readingsOfText(fixture("dcgm-4.9-mig-shared.prom"));
    const shared = readings.find(({ key }) => key === "GPU-a0")!;
    const small = readings.find(({ key }) => key === "GPU-a1/mig-7")!;
    const large = readings.find(({ key }) => key === "GPU-a1/mig-2")!;

    expect(readings).toHaveLength(3);
    expect(shared.values).toMatchObject({
      util: 83,
      fbUsed: 64424509440,
      fbTotal: 85899345920,
      smClock: 1980,
      xid: 79,
      throttleReasons: 68,
      rowRemapFailed: 1,
      eccDbe: 3,
    });
    expect(shared.pods.map(({ name }) => name)).toEqual(["train-0", "train-1"]);
    expect(small).toMatchObject({ mig: { instance: "7", profile: "1g.10gb" }, values: { engineActive: 2 } });
    expect(small.values.util).toBeUndefined();
    expect(large.pods).toEqual([]);
  });
});

describe("the exporter definitions", () => {
  it.each(gpuExporters.map((exporter) => [exporter.id, exporter] as const))(
    "%s maps or declares every catalog metric, never both, and no family twice",
    (_, exporter) => {
      for (const id of gpuMetricIds) {
        expect({ id, mapped: id in exporter.metrics }).toEqual({ id, mapped: !(id in exporter.notExposed) });
      }

      const names = Object.values(exporter.metrics).flatMap((families) => (families ?? []).map(({ name }) => name));

      expect(new Set(names).size).toBe(names.length);
    },
  );
});

const response = (status: number, body?: string): FetchResponse =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    body: body === undefined ? null : new Response(body).body,
  }) as unknown as FetchResponse;

const target = (index: number, namespace = "gpu-operator"): GpuExporterTarget => ({
  exporter: "dcgm",
  node: `node-${index}`,
  namespace,
  pod: `exporter-${index}`,
  port: 9400,
});

describe("reading exporters", () => {
  it("reads at most a round's worth, a few at a time, through the pods proxy", async () => {
    let inFlight = 0;
    let most = 0;
    const paths: string[] = [];
    const source = new ExporterGpuSource({
      exporters: gpuExporters,
      reduce: reduceStreamInProcess,
      now: () => 0,
      fetch: async (path) => {
        paths.push(path);
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;

        return response(200, fixture("dcgm-4.5-idle.prom"));
      },
    });
    const round = await source.round(
      Array.from({ length: 40 }, (_, index) => target(index)),
      new AbortController().signal,
    );

    expect(round.reads).toHaveLength(maxExportersPerRound);
    expect(most).toBeLessThanOrEqual(exporterConcurrency);
    expect(paths[0]).toBe("/api/v1/namespaces/gpu-operator/pods/exporter-0:9400/proxy/metrics");
    expect(round.reads[0].readings?.[0].node).toBe("node-0");
  });

  it("offers the namespaced pods/proxy grant when the API server refuses", async () => {
    const source = new ExporterGpuSource({
      exporters: gpuExporters,
      reduce: reduceStreamInProcess,
      now: () => 0,
      fetch: async () => response(403),
    });
    const round = await source.round([target(0, "monitoring")], new AbortController().signal);
    const state = exporterSourceState(round, 15, 1);

    expect(state.state).toBe("unavailable");
    expect(state.unavailable?.reason).toBe("forbidden");
    expect(state.unavailable?.fix?.text).toContain("namespace: monitoring");
    expect(state.unavailable?.fix?.text).toContain('resources: ["pods/proxy"]');
  });

  it("says a private control plane may not reach the pod when the proxy cannot", async () => {
    const source = new ExporterGpuSource({
      exporters: gpuExporters,
      reduce: reduceStreamInProcess,
      now: () => 0,
      fetch: async () => response(503),
    });
    const round = await source.round([target(0)], new AbortController().signal);

    expect(round.reads[0].unavailable).toMatchObject({ reason: "unreachable" });
    expect(round.reads[0].unavailable?.message).toContain("use Prometheus");
  });
});
