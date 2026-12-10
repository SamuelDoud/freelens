/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { dcgmExporter } from "./exporters";
import {
  exactRegex,
  fleetQuery,
  idleQuery,
  liveQuery,
  memoryErrorsQuery,
  presenceQuery,
  presentFamily,
  promString,
  throttleQuery,
  xidQuery,
} from "./promql";

import type { PrometheusGpuSchema } from "./promql";

const schema = (present: string[], matchers: string[] = []): PrometheusGpuSchema => ({
  exporter: dcgmExporter,
  present: new Set(present),
  nodeLabel: "Hostname",
  matchers,
});

const old = schema(["DCGM_FI_DEV_GPU_UTIL", "DCGM_FI_DEV_FB_USED", "DCGM_FI_DEV_FB_FREE", "DCGM_FI_DEV_GPU_TEMP"]);

describe("PromQL for GPUs", () => {
  it("escapes values for strings and exact regular expressions", () => {
    expect(promString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(exactRegex(["node.a", "b+c"])).toBe("node\\.a|b\\+c");
  });

  it("asks for every name of every family, with and without _total", () => {
    const query = presenceQuery(dcgmExporter);

    expect(query).toMatch(/^count by \(__name__\) \(\{__name__=~".*DCGM_FI_DEV_GPU_UTIL_RATIO\|/);
    expect(query).toContain("DCGM_FI_DEV_ECC_DBE_VOL_TOTAL_total");
  });

  it("uses the family the Prometheus has, scaled into the catalog's unit", () => {
    expect(presentFamily(old, "fbUsed")).toEqual({ name: "DCGM_FI_DEV_FB_USED", scale: 1024 * 1024 });
    expect(presentFamily(schema(["DCGM_FI_DEV_GPU_UTIL_RATIO"]), "util")).toEqual({
      name: "DCGM_FI_DEV_GPU_UTIL_RATIO",
      scale: 100,
    });
    expect(presentFamily(schema(["DCGM_FI_DEV_PCIE_REPLAY_COUNTER_total"]), "util")).toBeUndefined();
  });

  it("filters the live query by the node label, escaped", () => {
    expect(liveQuery(old, ["gpu.node-1"])).toContain('Hostname=~"gpu\\\\.node-1"');
  });

  it("adds a shared backend's cluster matcher to every selector", () => {
    const query = fleetQuery(schema(["DCGM_FI_DEV_GPU_UTIL"], ['cluster="prod"']))!;

    expect(query).toContain('DCGM_FI_DEV_GPU_UTIL{cluster="prod"}');
    expect(query).not.toMatch(/DCGM_FI_DEV_GPU_UTIL(?!\{cluster)/);
  });

  it("builds a check's query only from what is collected", () => {
    expect(idleQuery(old, { thresholdPercent: 5, windowMinutes: 60 })).toContain("[60m]");
    expect(idleQuery(old, { thresholdPercent: 5, windowMinutes: 60 })).toContain("< 5");
    expect(xidQuery(old)).toBeUndefined();
    expect(memoryErrorsQuery(old)).toBeUndefined();
    expect(throttleQuery(old)).toBeUndefined();
    expect(throttleQuery(schema(["DCGM_FI_DEV_CLOCK_THROTTLE_REASONS"]))).toContain("floor((");
  });
});
