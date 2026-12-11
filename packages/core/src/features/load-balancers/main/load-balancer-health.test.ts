/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultCloudPreferences } from "../../cloud/common/preferences";
import { AwsClusterAccess } from "../../cloud/main/aws/aws-access";
import { GcpClusterAccess } from "../../cloud/main/gcp/gcp-access";
import { fixture, staticCredentialProviders, testGate } from "../../cloud/main/test-utils/cloud-test-kit";
import { contextOf, node, pod, service } from "../common/__tests__/fixtures";
import { analyzeService } from "../common/analyze";
import { callsPerSweep, LoadBalancerHealth } from "./load-balancer-health";

import type { CloudPreferences } from "../../cloud/common/preferences";
import type { AwsTarget, GcpTarget } from "../../cloud/common/target";
import type { CloudFetch, CloudResponse } from "../../cloud/main/cloud-fetch";
import type { VerifiedCloudCluster } from "../../cloud/main/cluster-clouds";
import type { CloudLbRef, CloudLbState, SweepReport } from "../common/cloud";

const here = import.meta.dirname;
const text = (name: string) => fixture(here, name);
const tgArn = "arn:aws:elasticloadbalancing:us-west-2:111122223333:targetgroup/k8s-app-web-0a1b2c3d4e/0123456789abcdef";

const awsTarget: AwsTarget = {
  cloud: "aws",
  provider: "eks",
  clusterName: "prod",
  region: "us-west-2",
  profile: "work",
  source: "kubeconfig",
  tiedBy: "aws eks get-token, profile work",
};

const gcpTarget: GcpTarget = {
  cloud: "gcp",
  provider: "gke",
  project: "example-project",
  location: "us-central1",
  clusterName: "web",
  applicationDefault: false,
  env: {},
  source: "kubeconfig",
  tiedBy: "gke-gcloud-auth-plugin",
};

const response = (status: number, body: string): CloudResponse => ({
  status,
  headers: { "content-type": status < 300 ? "text/xml" : "text/xml" },
  body: new TextEncoder().encode(body),
});

type Answers = Record<string, string | ((count: number) => { status: number; body: string })>;

/** The Query APIs of ELB answer by action and version; anything else is a test failure. */
const elbFetch = (answers: Answers) => {
  const actions: string[] = [];
  const counts = new Map<string, number>();
  const fetch: CloudFetch = async (url, init) => {
    expect(url).toBe("https://elasticloadbalancing.us-west-2.amazonaws.com/");

    const params = new URLSearchParams(String(init.body));
    const key = `${params.get("Version") === "2012-06-01" ? "elb" : "elbv2"}:${params.get("Action")}`;
    const count = (counts.get(key) ?? 0) + 1;
    const answer = answers[key];

    counts.set(key, count);
    actions.push(key);

    if (answer === undefined) throw new Error(`No answer for ${key}`);

    const given = typeof answer === "string" ? { status: 200, body: text(answer) } : answer(count);

    return response(given.status, given.body);
  };

  return { fetch, actions };
};

const v2Answers: Answers = {
  "elbv2:DescribeTargetGroups": "elbv2-describe-target-groups.xml",
  "elbv2:DescribeLoadBalancers": "elbv2-describe-load-balancers.xml",
  "elbv2:DescribeListeners": "elbv2-describe-listeners.xml",
  "elbv2:DescribeTargetHealth": "elbv2-describe-target-health.xml",
  "elbv2:DescribeTags": "elbv2-describe-tags.xml",
  "elb:DescribeLoadBalancers": "elb-describe-load-balancers.xml",
  "elb:DescribeTags": "elb-describe-tags.xml",
  "elb:DescribeInstanceHealth": "elb-describe-instance-health.xml",
};

const clock = { now: Date.UTC(2026, 11, 10, 12) };

const awsSetUp = (
  answers: Answers = v2Answers,
  preferences: () => CloudPreferences = () => defaultCloudPreferences,
) => {
  const kit = testGate({ preferences, now: () => clock.now });
  const { fetch, actions } = elbFetch(answers);
  const aws = new AwsClusterAccess({ id: "c1", name: "prod" }, awsTarget, {
    gate: kit.gate,
    fetch,
    shellReady: async () => {},
    loadProviders: staticCredentialProviders(),
    now: () => clock.now,
  });
  const verified: VerifiedCloudCluster = {
    cloud: "aws",
    target: awsTarget,
    identity: {
      endpoint: "https://example.eks.amazonaws.com",
      region: "us-west-2",
      account: "111122223333",
      clusterName: "prod",
    },
    aws,
    described: {},
  };
  const published: SweepReport[] = [];
  const forCluster = vi.fn(async () => verified);
  const health = new LoadBalancerHealth({
    forCluster,
    onDisconnect: () => () => {},
    publish: (_, report) => published.push(report),
    now: () => clock.now,
    logInfo: () => {},
    callIntervalMs: 0,
  });

  return { health, actions, published, forCluster, usage: kit.usage };
};

const tgRef: CloudLbRef = { cloud: "aws", type: "target-groups", targetGroups: [{ arn: tgArn, label: "port 80" }] };

const ready = (state: CloudLbState) => {
  expect(state.state).toBe("ready");

  return (state as Extract<CloudLbState, { state: "ready" }>).result;
};

describe("load-balancer health on AWS", () => {
  beforeEach(() => {
    clock.now = Date.UTC(2026, 11, 10, 12);
  });

  it("reads a target group's load balancer, listeners and target health, through the gate", async () => {
    const { health, actions, usage } = awsSetUp();
    const result = ready(await health.health("c1", [tgRef]));

    expect(actions).toEqual([
      "elbv2:DescribeTargetGroups",
      "elbv2:DescribeLoadBalancers",
      "elbv2:DescribeListeners",
      "elbv2:DescribeTargetHealth",
    ]);
    expect(result.loadBalancers).toEqual([
      {
        name: "k8s-app-web-0a1b2c3d4e",
        type: "Network Load Balancer",
        scheme: "internet-facing",
        state: "active",
        listeners: ["TCP 80"],
      },
    ]);
    expect(result.groups).toEqual([
      {
        label: "port 80",
        targetType: "ip",
        healthCheck: "TCP traffic-port",
        targets: [
          { id: "10.0.1.5", ip: "10.0.1.5", port: 8080, state: "healthy" },
          {
            id: "10.0.2.7",
            ip: "10.0.2.7",
            port: 8080,
            state: "unhealthy",
            reason: "Target.Timeout",
            description: "Request timed out",
          },
          {
            id: "10.0.3.9",
            ip: "10.0.3.9",
            port: 8080,
            state: "draining",
            reason: "Target.DeregistrationInProgress",
            description: "Target deregistration is in progress",
          },
        ],
      },
    ]);
    expect(
      usage
        .state()
        .inventory.map(({ operation }) => operation)
        .sort(),
    ).toEqual([
      "elbv2:DescribeListeners",
      "elbv2:DescribeLoadBalancers",
      "elbv2:DescribeTargetGroups",
      "elbv2:DescribeTargetHealth",
    ]);
    expect(usage.state().recent.every(({ purpose }) => purpose === "load-balancers")).toBe(true);
  });

  it("answers from what it read in the last 30 seconds, and keeps a target group's settings for an hour", async () => {
    const { health, actions } = awsSetUp();

    await health.health("c1", [tgRef]);
    await health.health("c1", [tgRef]);
    expect(actions).toHaveLength(4);

    clock.now += 31_000;
    await health.health("c1", [tgRef]);
    expect(actions.slice(4)).toEqual([
      "elbv2:DescribeLoadBalancers",
      "elbv2:DescribeListeners",
      "elbv2:DescribeTargetHealth",
    ]);

    await health.health("c1", [tgRef], true);
    expect(actions).toHaveLength(10);
  });

  it("refuses a target group of another account or region before any call", async () => {
    const { health, actions } = awsSetUp();
    const result = ready(
      await health.health("c1", [
        {
          cloud: "aws",
          type: "target-groups",
          targetGroups: [
            { arn: tgArn.replace("111122223333", "444455556666"), label: "port 80" },
            { arn: tgArn.replace("us-west-2", "eu-west-1"), label: "port 81" },
          ],
        },
      ]),
    );

    expect(actions).toEqual([]);
    expect(result.notes).toEqual(["2 target groups are not of the cluster's account and region: not read."]);
  });

  it("reads a load balancer found by its name only when its tags name the cluster", async () => {
    const owned = awsSetUp();
    const result = ready(
      await owned.health.health("c1", [
        { cloud: "aws", type: "load-balancer", name: "k8s-app-web-0a1b2c3d4e", classic: false, service: "app/web" },
      ]),
    );

    expect(owned.actions).toEqual([
      "elbv2:DescribeLoadBalancers",
      "elbv2:DescribeTags",
      "elbv2:DescribeListeners",
      "elbv2:DescribeTargetGroups",
      "elbv2:DescribeTargetHealth",
    ]);
    expect(result.groups[0].label).toBe("TCP 8080");

    const other = awsSetUp();
    const refused = ready(
      await other.health.health("c1", [
        { cloud: "aws", type: "load-balancer", name: "k8s-app-web-0a1b2c3d4e", classic: false, service: "app/other" },
      ]),
    );

    expect(other.actions).toEqual(["elbv2:DescribeLoadBalancers", "elbv2:DescribeTags"]);
    expect(refused.notes).toEqual([
      "A load balancer named k8s-app-web-0a1b2c3d4e exists, but its tags do not name this cluster: it was not read.",
    ]);
  });

  it("notes a load balancer that does not exist", async () => {
    const { health } = awsSetUp({
      ...v2Answers,
      "elbv2:DescribeLoadBalancers": () => ({ status: 400, body: text("elbv2-load-balancer-not-found.xml") }),
    });
    const result = ready(
      await health.health("c1", [
        { cloud: "aws", type: "load-balancer", name: "k8s-app-gone-0a1b2c3d4e", classic: false },
      ]),
    );

    expect(result.notes).toEqual([
      "No load balancer named k8s-app-gone-0a1b2c3d4e was found in the cluster's account and region.",
    ]);
  });

  it("reads a Classic Load Balancer's instance health, and maps instances to nodes without showing their ids", async () => {
    const { health, actions } = awsSetUp();
    const cloud = await health.health("c1", [
      {
        cloud: "aws",
        type: "load-balancer",
        name: "a1d2a3b4c5e6f7a8b9c0d1e2f3a4b5c6",
        classic: true,
        service: "app/web",
      },
    ]);

    expect(actions).toEqual(["elb:DescribeLoadBalancers", "elb:DescribeTags", "elb:DescribeInstanceHealth"]);
    expect(ready(cloud).groups[0].targets.map(({ state, reason }) => [state, reason])).toEqual([
      ["healthy", undefined],
      ["unhealthy", "Instance"],
    ]);

    const nodes = [
      node("ip-a", { providerID: "aws:///us-west-2a/i-0aaaaaaaaaaaaaaaa" }),
      node("ip-b", { providerID: "aws:///us-west-2b/i-0bbbbbbbbbbbbbbbb" }),
    ];
    const svc = service("app", "web", {
      hostname: "a1d2a3b4c5e6f7a8b9c0d1e2f3a4b5c6-1234567890.us-west-2.elb.amazonaws.com",
    });
    const report = analyzeService(
      svc,
      contextOf({ nodes, pods: [pod("app", "web-1", { labels: { app: "web" }, node: "ip-a" })], cloud: "aws" }),
      { cloud },
    );

    expect(report.verdict).toEqual({ status: "warning", text: "Degraded: 1 of 2 targets unhealthy" });
    expect(JSON.stringify(report)).not.toMatch(/i-0[ab]/);
  });

  it("names the permission AWS denied, and makes no call while the feature is off", async () => {
    const denied = awsSetUp({
      ...v2Answers,
      "elbv2:DescribeTargetGroups": () => ({ status: 403, body: text("elbv2-access-denied.xml") }),
    });
    const state = await denied.health.health("c1", [tgRef]);

    expect(state.state).toBe("unavailable");
    expect((state as Extract<CloudLbState, { state: "unavailable" }>).unavailable).toMatchObject({
      reason: "cloud-denied",
    });
    expect((state as Extract<CloudLbState, { state: "unavailable" }>).unavailable.message).toMatch(
      /elasticloadbalancing:Describe/,
    );

    const off = awsSetUp(v2Answers, () => ({
      ...defaultCloudPreferences,
      features: { ...defaultCloudPreferences.features, "load-balancers": false },
    }));
    const switchedOff = await off.health.health("c1", [tgRef]);

    expect(off.actions).toEqual([]);
    expect(switchedOff).toMatchObject({ state: "unavailable", unavailable: { reason: "switched-off" } });
  });

  it("stops at ten calls for one object", async () => {
    const { health, actions } = awsSetUp();
    const many: CloudLbRef = {
      cloud: "aws",
      type: "target-groups",
      targetGroups: Array.from({ length: 15 }, (_, index) => ({ arn: tgArn, label: `port ${80 + index}` })),
    };
    const result = ready(await health.health("c1", [many]));

    expect(actions).toHaveLength(10);
    expect(result.notes.at(-1)).toMatch(/calls one read may make were spent/);
  });

  it("backs off when AWS throttles", async () => {
    const { health } = awsSetUp({
      ...v2Answers,
      "elbv2:DescribeTargetGroups": () => ({ status: 400, body: text("elbv2-throttling.xml") }),
    });

    expect(await health.health("c1", [tgRef])).toMatchObject({
      state: "unavailable",
      unavailable: { reason: "unreachable", retryAt: clock.now + 5 * 60_000 },
    });
  });
});

describe("the background sweep", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  const item = (
    uid: string,
  ): Parameters<LoadBalancerHealth["setPlan"]>[1] extends readonly (infer Item)[] | undefined ? Item : never => ({
    uid,
    kind: "Service",
    namespace: "app",
    name: uid,
    refs: [tgRef],
  });

  it("makes no call, and no identity check, without suspicious objects", async () => {
    const { health, actions, forCluster } = awsSetUp();

    health.setPlan("c1", []);
    await vi.advanceTimersByTimeAsync(20 * 60_000);

    expect(actions).toEqual([]);
    expect(forCluster).not.toHaveBeenCalled();
  });

  it("reads the suspicious objects every ten minutes, within its budget, and publishes what it read", async () => {
    const { health, actions, published } = awsSetUp();
    const items = Array.from({ length: 30 }, (_, index) => item(`uid-${index}`));

    health.setPlan("c1", items);
    await vi.advanceTimersByTimeAsync(6_000);

    expect(published).toHaveLength(1);
    expect(actions.length).toBeLessThanOrEqual(callsPerSweep);
    expect(Object.keys(published[0].results).length).toBeGreaterThan(10);

    const first = new Set(Object.keys(published[0].results));

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(published).toHaveLength(2);
    // The objects not read the first time come first the second time.
    expect(Object.keys(published[1].results).filter((uid) => !first.has(uid)).length).toBeGreaterThan(0);

    expect(health.setPlan("c1", undefined)?.results).toBeDefined();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(published).toHaveLength(2);
  });
});

describe("load-balancer health on Google Cloud", () => {
  const gcpSetUp = (answers: Record<string, { status?: number; body: string }>) => {
    const kit = testGate({ now: () => clock.now });
    const requests: { method: string; url: string; body?: string }[] = [];
    const fetch: CloudFetch = async (url, init) => {
      const body = typeof init.body === "string" ? init.body : undefined;

      requests.push({ method: init.method, url, ...(body ? { body } : {}) });

      const path = new URL(url).pathname;
      const answer = Object.entries(answers).find(([suffix]) => path.endsWith(suffix))?.[1];

      return answer
        ? {
            status: answer.status ?? 200,
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode(answer.body),
          }
        : {
            status: 404,
            headers: { "content-type": "application/json" },
            body: new TextEncoder().encode('{"error":{"code":404,"message":"not found"}}'),
          };
    };
    const gcp = new GcpClusterAccess({ id: "c1", name: "web" }, gcpTarget, {
      gate: kit.gate,
      fetch,
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({
          credential: { access_token: "ya29.token", token_expiry: new Date(clock.now + 3_600_000).toISOString() },
        }),
        stderr: "",
        timedOut: false,
      }),
      env: () => ({}),
      shellReady: async () => {},
      exists: () => false,
      platform: "linux",
      now: () => clock.now,
    });
    const health = new LoadBalancerHealth({
      forCluster: async () => ({
        cloud: "gcp",
        target: gcpTarget,
        identity: {
          endpoint: "https://203.0.113.10",
          project: "example-project",
          location: "us-central1",
          clusterName: "web",
        },
        gcp,
        described: {} as never,
      }),
      onDisconnect: () => () => {},
      publish: () => {},
      now: () => clock.now,
      logInfo: () => {},
      callIntervalMs: 0,
    });

    return { health, requests, usage: kit.usage };
  };

  it("reads a NEG's endpoints with their health", async () => {
    const { health, requests } = gcpSetUp({
      "/k8s1-0a1b2c3d-app-web-80-0a1b2c3d/listNetworkEndpoints": { body: text("gcp-list-network-endpoints.json") },
    });
    const result = ready(
      await health.health("c1", [
        {
          cloud: "gcp",
          type: "negs",
          negs: [{ name: "k8s1-0a1b2c3d-app-web-80-0a1b2c3d", zone: "us-central1-a", label: "port 80, us-central1-a" }],
        },
        {
          cloud: "gcp",
          type: "negs",
          negs: [{ name: "k8s1-gone", zone: "us-central1-b", label: "port 80, us-central1-b" }],
        },
      ]),
    );

    expect(requests[0]).toEqual({
      method: "POST",
      url: "https://compute.googleapis.com/compute/v1/projects/example-project/zones/us-central1-a/networkEndpointGroups/k8s1-0a1b2c3d-app-web-80-0a1b2c3d/listNetworkEndpoints",
      body: '{"healthStatus":"SHOW"}',
    });
    expect(result.groups[0].targets.map(({ ip, instanceName, state }) => [ip, instanceName, state])).toEqual([
      ["10.8.0.12", "gke-web-default-pool-0a1b2c3d-abcd", "healthy"],
      ["10.8.1.7", "gke-web-default-pool-0a1b2c3d-efgh", "unhealthy"],
    ]);
    expect(result.notes).toEqual([
      "The network endpoint group k8s1-gone in us-central1-b was not found in the cluster's project.",
    ]);
  });

  it("reads a backend service's groups once, then their health", async () => {
    const { health, requests, usage } = gcpSetUp({
      "/getHealth": { body: text("gcp-get-health.json") },
      "/backendServices/k8s1-0a1b2c3d-app-web-80-0a1b2c3d": { body: text("gcp-backend-service.json") },
    });
    const result = ready(
      await health.health("c1", [
        { cloud: "gcp", type: "backend-services", names: ["k8s1-0a1b2c3d-app-web-80-0a1b2c3d"], regional: false },
      ]),
    );

    expect(requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
      "GET /compute/v1/projects/example-project/global/backendServices/k8s1-0a1b2c3d-app-web-80-0a1b2c3d",
      "POST /compute/v1/projects/example-project/global/backendServices/k8s1-0a1b2c3d-app-web-80-0a1b2c3d/getHealth",
    ]);
    expect(result.groups[0]).toMatchObject({
      label: "k8s1-0a1b2c3d-app-web-80-0a1b2c3d · NEG us-central1-a",
      targetType: "ip",
    });
    expect(result.groups[0].targets.map(({ state, reason }) => [state, reason])).toEqual([
      ["healthy", undefined],
      ["unhealthy", "TIMEOUT"],
    ]);
    expect(
      usage
        .state()
        .inventory.map(({ operation }) => operation)
        .sort(),
    ).toEqual(["compute.backendServices.get", "compute.backendServices.getHealth"]);
  });

  it("names the permission Google Cloud denied", async () => {
    const { health } = gcpSetUp({ "/listNetworkEndpoints": { status: 403, body: text("gcp-forbidden.json") } });
    const state = await health.health("c1", [
      {
        cloud: "gcp",
        type: "negs",
        negs: [{ name: "k8s1-0a1b2c3d-app-web-80-0a1b2c3d", zone: "us-central1-a", label: "port 80" }],
      },
    ]);

    expect(state).toMatchObject({ state: "unavailable", unavailable: { reason: "cloud-denied" } });
  });
});
