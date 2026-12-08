/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { kshSource } from "../../providers/eks/common/eks-sources";
import { reduceStreamInProcess } from "../engine/reduce-stream";
import { anyAccept, PrometheusSourceRunner, prometheusAccept } from "./k8s-prometheus";

import type { ClusterFetch, ClusterFetchInit } from "./source-runner";

const pendingPods = 'scheduler_pending_pods{queue="active"} 3\nscheduler_pending_pods{queue="backoff"} 1\n';

const runWith = async (answer: (init: ClusterFetchInit | undefined) => Response) => {
  const asked: (string | undefined)[] = [];
  const fetch: ClusterFetch = async (_path, init) => {
    asked.push(init?.accept);

    return answer(init) as never;
  };
  const result = await new PrometheusSourceRunner(kshSource).run({
    fetch,
    reduce: reduceStreamInProcess,
    now: () => 1_800_000_000_000,
    signal: new AbortController().signal,
  });

  return { asked, result };
};

describe("PrometheusSourceRunner", () => {
  it("prefers the Prometheus text format and accepts anything else", async () => {
    const { asked, result } = await runWith(() => new Response(pendingPods));

    expect(asked).toEqual([prometheusAccept]);
    expect(prometheusAccept).toMatch(/^text\/plain;version=0\.0\.4;q=1, /);
    expect(prometheusAccept).toContain("*/*");
    expect(result.metrics.get("scheduler.pendingPods")?.values.get("")?.value).toBe(4);
  });

  it("asks again for anything once a server answers 406, and parses the text whatever its type", async () => {
    const { asked, result } = await runWith((init) =>
      init?.accept === anyAccept
        ? new Response(pendingPods, { headers: { "Content-Type": "application/json" } })
        : new Response("not acceptable", { status: 406, statusText: "Not Acceptable" }),
    );

    expect(asked).toEqual([prometheusAccept, anyAccept]);
    expect(result.unavailable).toBeUndefined();
    expect(result.metrics.get("scheduler.pendingPods")?.values.get("")?.value).toBe(4);
  });

  it("asks only once more, and reports a second 406", async () => {
    const { asked, result } = await runWith(
      () => new Response("not acceptable", { status: 406, statusText: "Not Acceptable" }),
    );

    expect(asked).toEqual([prometheusAccept, anyAccept]);
    expect(result.unavailable).toMatchObject({
      reason: "unreachable",
      message: "GET /apis/metrics.eks.amazonaws.com/v1/ksh/container/metrics answered 406 Not Acceptable.",
    });
  });
});
