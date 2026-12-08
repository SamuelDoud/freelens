/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { defaultCloudPreferences } from "../../../cloud/common/preferences";
import { AwsClusterAccess } from "../../../cloud/main/aws/aws-access";
import { GcpClusterAccess } from "../../../cloud/main/gcp/gcp-access";
import {
  fakeCloudFetch,
  fixture,
  staticCredentialProviders,
  testGate,
} from "../../../cloud/main/test-utils/cloud-test-kit";
import { cloudwatchSource } from "../../providers/eks/common/eks-sources";
import { gcmSource } from "../../providers/gke/common/gke-sources";
import { reduceStreamInProcess } from "../engine/reduce-stream";
import { CloudWatchSourceRunner } from "./cloudwatch";
import { GcmSourceRunner } from "./gcm-promql";
import { historyRangeOf } from "./source-runner";

import type { AwsTarget, GcpTarget } from "../../../cloud/common/target";
import type { GkeCluster } from "../../../cloud/main/gke/gke-cloud";
import type { RecordedRequest } from "../../../cloud/main/test-utils/cloud-test-kit";
import type { SourceContext } from "./source-runner";

const here = import.meta.dirname;
const now = Date.UTC(2025, 11, 6, 12, 0);
const range = historyRangeOf("1h", now);

const context: SourceContext = {
  clusterId: "c1",
  fetch: async () => {
    throw new Error("a cloud source reads no Kubernetes path");
  },
  reduce: reduceStreamInProcess,
  now: () => now,
  signal: new AbortController().signal,
};

const awsTarget: AwsTarget = {
  cloud: "aws",
  provider: "eks",
  clusterName: "prod",
  region: "us-west-2",
  profile: "work",
  source: "kubeconfig",
  tiedBy: "aws eks get-token, profile work",
};

/** GetMetricData's answer: each metric's value is the number in this table, at two minutes of the range. */
const cloudwatchValues: Record<string, number> = {
  apiserver_request_total: 6000,
  apiserver_request_total_4XX: 120,
  apiserver_request_total_5XX: 60,
  apiserver_request_total_429: 30,
  apiserver_request_duration_seconds_GET_P99: 0.05,
  apiserver_request_duration_seconds_LIST_P99: 0.7,
  apiserver_storage_size_bytes: 1.2e9,
  scheduler_pending_pods: 4,
  scheduler_pending_pods_ACTIVEQ: 3,
};

const getMetricData = (request: RecordedRequest) => {
  const body = JSON.parse(request.body ?? "{}") as {
    MetricDataQueries: { Id: string; MetricStat: { Metric: { MetricName: string }; Period: number } }[];
  };

  return JSON.stringify({
    MetricDataResults: body.MetricDataQueries.map(({ Id, MetricStat }) => ({
      Id,
      Label: MetricStat.Metric.MetricName,
      Timestamps: [range.startMs / 1000, range.startMs / 1000 + 60],
      Values: [cloudwatchValues[MetricStat.Metric.MetricName], cloudwatchValues[MetricStat.Metric.MetricName]],
      StatusCode: "Complete",
    })),
    Messages: [],
  });
};

const cloudwatchSetUp = (options: Parameters<typeof testGate>[0] = {}, version = "1.30") => {
  const kit = testGate({ now: () => now, ...options });
  const monitoring = /^https:\/\/monitoring\.us-west-2\.amazonaws\.com\/$/;
  const { fetch, requests } = fakeCloudFetch([
    { method: "POST", url: monitoring, target: "ListMetrics", body: fixture(here, "cloudwatch-list-metrics.json") },
    { method: "POST", url: monitoring, target: "GetMetricData", body: getMetricData },
  ]);
  const aws = new AwsClusterAccess({ id: "c1", name: "prod" }, awsTarget, {
    gate: kit.gate,
    fetch,
    shellReady: async () => {},
    loadProviders: staticCredentialProviders(),
  });
  const runner = new CloudWatchSourceRunner(cloudwatchSource, {
    cloudFor: async () => ({
      cloud: "aws",
      target: awsTarget,
      identity: { endpoint: "https://x.yl4.us-west-2.eks.amazonaws.com", clusterName: "prod", region: "us-west-2" },
      aws,
      described: { name: "prod", version },
    }),
  });

  return { ...kit, runner, requests };
};

describe("CloudWatch history of an EKS cluster", () => {
  it("asks which metrics the cluster publishes once, and requests only those", async () => {
    const { runner, requests } = cloudwatchSetUp();

    await runner.history(context, range);
    await runner.history(context, range);

    const targets = requests.map(({ headers }) => headers["x-amz-target"]?.split(".").pop());

    expect(targets).toEqual(["ListMetrics", "GetMetricData", "GetMetricData"]);

    const asked = JSON.parse(requests[1].body ?? "{}") as {
      MetricDataQueries: {
        MetricStat: { Metric: { MetricName: string; Dimensions: unknown }; Period: number; Stat: string };
      }[];
      StartTime: number;
      EndTime: number;
    };

    expect(asked.MetricDataQueries.map(({ MetricStat }) => MetricStat.Metric.MetricName).sort()).toEqual(
      Object.keys(cloudwatchValues).sort(),
    );
    expect(asked.MetricDataQueries[0].MetricStat).toMatchObject({
      Metric: { Dimensions: [{ Name: "ClusterName", Value: "prod" }] },
      Period: 60,
    });
    expect(asked.EndTime * 1000 - asked.StartTime * 1000).toBe(3_600_000);
  });

  it("turns per-minute sums into rates, keeps gauges, splits by dimension, and derives the ratio", async () => {
    const { runner } = cloudwatchSetUp();
    const result = await runner.history(context, range);
    const at = (id: string, key = "") => result.metrics.get(id as never)?.series.get(key)?.values;

    expect(result.unavailable).toBeUndefined();
    expect(at("apiserver.requestRate")).toEqual([100, 100]);
    expect(at("apiserver.requestRate", "codeClass=4xx")).toEqual([2, 2]);
    expect(at("apiserver.requestRate", "codeClass=5xx")).toEqual([1, 1]);
    expect(at("apiserver.errorRatio")).toEqual([0.01, 0.01]);
    expect(at("apiserver.throttleRate")).toEqual([0.5, 0.5]);
    expect(at("apiserver.latencyP99", "verb=LIST")).toEqual([0.7, 0.7]);
    // No metric is the total of the verbs: the slowest stands for it.
    expect(at("apiserver.latencyP99")).toEqual([0.7, 0.7]);
    // The name AWS's documents disagree on: the one the cluster publishes is read.
    expect(at("storage.dbSizeBytes")).toEqual([1.2e9, 1.2e9]);
    expect(at("scheduler.pendingPods", "queue=active")).toEqual([3, 3]);
    expect(result.metrics.get("apiserver.requestRate")?.times).toEqual([range.startMs, range.startMs + 60_000]);
  });

  it("says which metrics the cluster does not publish", async () => {
    const { runner } = cloudwatchSetUp();
    const result = await runner.history(context, range);

    expect(result.missing.get("storage.dbInUseBytes")).toEqual({
      reason: "not-exposed",
      message: "CloudWatch has no etcd_mvcc_db_total_size_in_use_in_bytes for this cluster.",
    });
  });

  it("meters every read: ListMetrics per request, GetMetricData per metric requested", async () => {
    const { runner, usage } = cloudwatchSetUp();

    await runner.history(context, range);

    const state = usage.state();
    const getMetricData = state.inventory.find(({ operation }) => operation === "cloudwatch:GetMetricData");
    const listMetrics = state.inventory.find(({ operation }) => operation === "cloudwatch:ListMetrics");

    expect(getMetricData?.costUsd).toBeCloseTo(Object.keys(cloudwatchValues).length * 0.00001, 10);
    expect(listMetrics?.costUsd).toBeCloseTo(0.00001, 10);
    expect(state.spentUsd).toBeCloseTo((Object.keys(cloudwatchValues).length + 1) * 0.00001, 10);
  });

  it("reads nothing billed with no billed reads, and says so", async () => {
    const { runner, requests } = cloudwatchSetUp({
      preferences: () => ({ ...defaultCloudPreferences, limit: { mode: "none", fixedUsd: 5 } }),
    });
    const result = await runner.history(context, range);

    expect(requests).toHaveLength(0);
    expect(result.unavailable).toMatchObject({
      reason: "switched-off",
      message: expect.stringMatching(/Billed cloud reads are off/),
    });
  });

  it("stops at the month's limit", async () => {
    const { runner, requests } = cloudwatchSetUp({
      preferences: () => ({ ...defaultCloudPreferences, limit: { mode: "fixed", fixedUsd: 0.00005 } }),
    });
    const result = await runner.history(context, range);

    // ListMetrics fits; the nine metrics of GetMetricData do not.
    expect(requests.map(({ headers }) => headers["x-amz-target"]?.split(".").pop())).toEqual(["ListMetrics"]);
    expect(result.unavailable?.message).toMatch(/monthly limit on billed cloud reads is reached/);
  });

  it("tells a cluster older than 1.28, which publishes nothing", async () => {
    const { runner, requests } = cloudwatchSetUp({}, "1.27");
    const result = await runner.history(context, range);

    expect(requests).toHaveLength(0);
    expect(result.unavailable?.reason).toBe("version");
  });

  it("passes on why the cluster's cloud cannot be read", async () => {
    const runner = new CloudWatchSourceRunner(cloudwatchSource, {
      cloudFor: async () => ({ reason: "identity-mismatch", message: "not the kubeconfig's cluster" }),
    });

    expect((await runner.history(context, range)).unavailable).toEqual({
      reason: "identity-mismatch",
      message: "not the kubeconfig's cluster",
    });
  });
});

const gcpTarget: GcpTarget = {
  cloud: "gcp",
  provider: "gke",
  project: "my-project-1",
  location: "europe-west1-b",
  clusterName: "web",
  applicationDefault: false,
  env: {},
  source: "kubeconfig",
  tiedBy: "gke-gcloud-auth-plugin",
};

const gcmSetUp = (described: GkeCluster) => {
  const kit = testGate({ now: () => now });
  const query =
    /^https:\/\/monitoring\.googleapis\.com\/v1\/projects\/my-project-1\/location\/global\/prometheus\/api\/v1\/query_range\?/;
  const queryOf = (request: RecordedRequest) => new URL(request.url).searchParams.get("query") ?? "";
  const { fetch, requests } = fakeCloudFetch([
    {
      method: "GET",
      url: query,
      body: (request) =>
        /^sum by \(code\) \(rate\(apiserver_request_total\{/.test(queryOf(request))
          ? fixture(here, "gcm-request-total.json")
          : /histogram_quantile\(0\.99, sum by \(verb, le\)/.test(queryOf(request))
            ? fixture(here, "gcm-latency-p99.json")
            : fixture(here, "gcm-empty.json"),
    },
  ]);
  const gcp = new GcpClusterAccess({ id: "c1", name: "web" }, gcpTarget, {
    gate: kit.gate,
    fetch,
    run: async () => ({
      code: 0,
      stdout: JSON.stringify({
        credential: { access_token: "ya29.test", token_expiry: new Date(now + 3_600_000).toISOString() },
      }),
      stderr: "",
      timedOut: false,
    }),
    env: () => ({}),
    shellReady: async () => {},
    exists: () => false,
    platform: "linux",
    now: () => now,
  });
  const runner = new GcmSourceRunner(gcmSource, {
    cloudFor: async () => ({
      cloud: "gcp",
      target: gcpTarget,
      identity: { endpoint: "34.1.2.3", clusterName: "web", location: "europe-west1-b", project: "my-project-1" },
      gcp,
      described,
    }),
  });

  return { ...kit, runner, requests, queryOf };
};

describe("Cloud Monitoring history of a GKE cluster", () => {
  it("queries the cluster's series, grouped, with its labels escaped and the range's step", async () => {
    const { runner, requests, queryOf } = gcmSetUp(JSON.parse(fixture(here, "gke-cluster-metrics-apiserver.json")));

    await runner.history(context, range);

    const requestRate = requests.find((request) => queryOf(request).startsWith("sum by (code)"));
    const url = new URL(requestRate!.url);

    expect(queryOf(requestRate!)).toBe(
      'sum by (code) (rate(apiserver_request_total{cluster="web",location="europe-west1-b"}[300s]))',
    );
    expect(url.searchParams.get("step")).toBe("60s");
    expect(Number(url.searchParams.get("end")) - Number(url.searchParams.get("start"))).toBe(3600);
    expect(requestRate!.headers.authorization).toBe("Bearer ya29.test");
  });

  it("normalizes the codes into classes and totals them; takes the slowest verb as the total latency", async () => {
    const { runner } = gcmSetUp(JSON.parse(fixture(here, "gke-cluster-metrics-apiserver.json")));
    const result = await runner.history(context, range);
    const at = (id: string, key = "") => result.metrics.get(id as never)?.series.get(key)?.values;

    expect(at("apiserver.requestRate", "codeClass=2xx")).toEqual([42, 45]);
    expect(at("apiserver.requestRate", "codeClass=4xx")).toEqual([1.5, 0.5]);
    expect(at("apiserver.requestRate")).toEqual([43.5, 45.5]);
    expect(at("apiserver.latencyP99")).toEqual([0.4, 0.3]);
  });

  it("gives the command that turns on what the cluster's owner left off, with what it costs, and reads none of it", async () => {
    const { runner, requests, queryOf } = gcmSetUp(JSON.parse(fixture(here, "gke-cluster-metrics-apiserver.json")));
    const result = await runner.history(context, range);

    expect(result.missing.get("scheduler.pendingPods")).toEqual({
      reason: "not-enabled",
      message: "The cluster's SCHEDULER metrics are not turned on in Cloud Monitoring.",
      fix: {
        kind: "command",
        text: "gcloud container clusters update web --location=europe-west1-b --monitoring=SYSTEM,API_SERVER,SCHEDULER,CONTROLLER_MANAGER",
        cost: "The cluster's project is billed for the samples as Managed Service for Prometheus ingestion.",
      },
    });
    expect(requests.some((request) => /scheduler_/.test(queryOf(request)))).toBe(false);
  });

  it("reads nothing when the control-plane metrics are off altogether", async () => {
    const { runner, requests } = gcmSetUp({
      name: "web",
      monitoringConfig: { componentConfig: { enableComponents: ["SYSTEM_COMPONENTS"] } },
    });
    const result = await runner.history(context, range);

    expect(requests).toHaveLength(0);
    expect(result.unavailable).toMatchObject({ reason: "not-enabled", fix: { kind: "command" } });
  });

  it("meters each query by the series it returned", async () => {
    const { runner, usage } = gcmSetUp(JSON.parse(fixture(here, "gke-cluster-metrics-apiserver.json")));

    await runner.history(context, range);

    const row = usage.state().inventory.find(({ operation }) => operation === "monitoring.prometheus.query");

    // Three series for the request rate, two for the latency, none for the others.
    expect(row?.costUsd).toBeCloseTo(5 * 0.5e-6, 12);
  });
});
