/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectProvider } from "../../control-plane/common/detection";
import { aksProvider } from "../../control-plane/providers/aks/common/aks-provider";
import { eksProvider } from "../../control-plane/providers/eks/common/eks-provider";
import { genericProvider } from "../../control-plane/providers/generic/common/generic-provider";
import { gkeProvider } from "../../control-plane/providers/gke/common/gke-provider";
import { defaultCloudPreferences } from "../common/preferences";
import { detectedCloudOf } from "../common/target";
import { AwsClusterAccess } from "./aws/aws-access";
import { ClusterClouds, failureBackoffMs, postureIntervalMs } from "./cluster-clouds";
import { fakeCloudFetch, fixture, staticCredentialProviders, testGate } from "./test-utils/cloud-test-kit";

import type { CloudPostureState } from "../common/posture";
import type { ClusterCloudPreferences } from "../common/preferences";
import type { KubeconfigSignals } from "../common/target";
import type { FakeRoute } from "./test-utils/cloud-test-kit";

const eksFixtures = join(import.meta.dirname, "eks");
const eksServer = "https://a0dccd80a04f01705dd065655c30cc3d.yl4.us-west-2.eks.amazonaws.com";
const arn = "arn:aws:eks:us-west-2:012345678910:cluster/prod";

const eksSignals: KubeconfigSignals = {
  server: eksServer,
  contextName: arn,
  clusterName: arn,
  userName: arn,
  exec: {
    command: "aws",
    args: ["--region", "us-west-2", "eks", "get-token", "--cluster-name", "prod"],
    env: { AWS_PROFILE: "work" },
  },
};

const kubeadmSignals: KubeconfigSignals = {
  server: "https://192.168.1.10:6443",
  contextName: "kubernetes-admin@kubernetes",
  clusterName: "kubernetes",
  userName: "kubernetes-admin",
};

const eksApi = "https://eks\\.[a-z0-9-]+\\.amazonaws\\.com";
const eksRoutes = (): FakeRoute[] =>
  [
    ["/clusters/prod", "describe-cluster.json"],
    ["/cluster-versions\\?.*", "describe-cluster-versions.json"],
    ["/clusters/prod/addons(\\?.*)?", "list-addons.json"],
    ["/clusters/prod/addons/vpc-cni", "describe-addon-vpc-cni.json"],
    ["/clusters/prod/addons/coredns", "describe-addon-coredns.json"],
    ["/addons/supported-versions\\?.*addonName=vpc-cni.*", "describe-addon-versions-vpc-cni.json"],
    ["/addons/supported-versions\\?.*addonName=coredns.*", "describe-addon-versions-coredns.json"],
    ["/clusters/prod/node-groups(\\?.*)?", "list-nodegroups.json"],
    ["/clusters/prod/node-groups/standard", "describe-nodegroup-standard.json"],
    ["/clusters/prod/node-groups/spot", "describe-nodegroup-spot.json"],
  ].map(([path, file]) => ({ method: "GET", url: new RegExp(`^${eksApi}${path}$`), body: fixture(eksFixtures, file) }));

const providers = [genericProvider, eksProvider, gkeProvider, aksProvider];

const setUp = (
  options: {
    signals?: KubeconfigSignals;
    settings?: ClusterCloudPreferences;
    routes?: FakeRoute[];
    clusterOff?: boolean;
  } = {},
) => {
  const signals = options.signals ?? eksSignals;
  const kit = testGate({ clusterOff: () => options.clusterOff ?? false, preferences: () => defaultCloudPreferences });
  const { fetch, requests } = fakeCloudFetch([
    ...(options.routes ?? []),
    ...eksRoutes(),
    {
      method: "POST",
      url: /^https:\/\/ec2\.us-west-2\.amazonaws\.com\/$/,
      body: fixture(eksFixtures, "describe-subnets.xml"),
    },
  ]);
  const published: CloudPostureState[] = [];
  const disconnects = new Map<string, () => void>();
  const made = { aws: 0, destroyed: 0 };
  const clouds = new ClusterClouds({
    clusterInfo: (id) => ({ id, name: "prod", preferences: options.settings ?? {} }),
    detect: async () => ({
      detected: detectedCloudOf(
        selectProvider(providers, {
          ...signals,
          apiGroups: [],
          ...(options.settings?.provider ? { choice: options.settings.provider } : {}),
        }),
      ),
      signals,
    }),
    gate: kit.gate,
    aws: (cluster, target) => {
      made.aws += 1;

      const access = new AwsClusterAccess(cluster, target, {
        gate: kit.gate,
        fetch,
        shellReady: async () => {},
        loadProviders: staticCredentialProviders(),
      });
      const destroy = access.destroy.bind(access);

      access.destroy = () => {
        made.destroyed += 1;
        destroy();
      };

      return access;
    },
    gcp: () => {
      throw new Error("not a GKE cluster");
    },
    azure: () => {
      throw new Error("not an AKS cluster");
    },
    onDisconnect: (id, callback) => {
      disconnects.set(id, callback);

      return () => disconnects.delete(id);
    },
    publishPosture: (_id, posture) => published.push(posture),
    now: () => Date.now(),
    logInfo: () => {},
  });

  return { ...kit, clouds, requests, published, disconnects, made };
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2025, 0, 6), toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the cloud side of a cluster", () => {
  it("makes no cloud call at all for a cluster without a cloud, and says so without an error", async () => {
    const { clouds, requests, usage, made } = setUp({ signals: kubeadmSignals });

    expect(await clouds.posture("c1")).toEqual({
      state: "none",
      message: "No cloud provider detected: Freelens makes no cloud call for this cluster.",
    });
    expect(await clouds.upgradeInsights("c1", "1.31")).toMatchObject({ state: "none" });
    expect(await clouds.forCluster("c1", "history")).toMatchObject({ none: true });
    expect(await clouds.status("c1")).toMatchObject({ state: "none" });
    expect(requests).toHaveLength(0);
    expect(made.aws).toBe(0);
    expect(usage.state().recent).toEqual([]);
  });

  it("makes no call for an EKS cluster whose kubeconfig ties no credentials, and says where to name them", async () => {
    const { clouds, requests } = setUp({ signals: { ...eksSignals, exec: undefined } });

    expect(await clouds.posture("c1")).toMatchObject({
      state: "unavailable",
      unavailable: { reason: "no-credentials" },
    });
    expect((await clouds.status("c1")).message).toMatch(/Cluster Settings → Cloud/);
    expect(requests).toHaveLength(0);
  });

  it("makes no call for a cluster whose cloud calls are off in its settings", async () => {
    const { clouds, requests } = setUp({ clusterOff: true });

    expect(await clouds.posture("c1")).toMatchObject({ state: "unavailable", unavailable: { reason: "switched-off" } });
    expect(await clouds.status("c1")).toMatchObject({ state: "off" });
    expect(requests).toHaveLength(0);
  });

  it("checks the identity once per connection, before anything else", async () => {
    const { clouds, requests } = setUp();

    expect(await clouds.forCluster("c1", "history")).toMatchObject({ cloud: "aws", identity: { clusterName: "prod" } });
    expect(await clouds.forCluster("c1", "upgrade-insights")).toMatchObject({ cloud: "aws" });
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual(["/clusters/prod"]);
    expect(await clouds.status("c1")).toMatchObject({ state: "verified", tiedBy: "aws eks get-token, profile work" });
  });

  it("stops every cloud call when the cloud's cluster is not the kubeconfig's, until the user tries again", async () => {
    const { clouds, requests } = setUp({
      signals: { ...eksSignals, server: "https://another.yl4.us-west-2.eks.amazonaws.com" },
    });

    expect(await clouds.forCluster("c1", "history")).toMatchObject({ reason: "identity-mismatch" });
    vi.advanceTimersByTime(60 * 60_000);
    expect(await clouds.forCluster("c1", "history")).toMatchObject({ reason: "identity-mismatch" });
    expect(await clouds.posture("c1")).toMatchObject({
      state: "unavailable",
      unavailable: { reason: "identity-mismatch" },
    });
    expect(requests).toHaveLength(1);

    await clouds.retry("c1");
    await clouds.forCluster("c1", "history");
    expect(requests).toHaveLength(2);
  });

  it("backs off after a failure: a minute, then five, then until the user acts", async () => {
    const { clouds, requests } = setUp({
      routes: [
        {
          method: "GET",
          url: new RegExp(`^${eksApi}/clusters/prod$`),
          status: 403,
          headers: { "x-amzn-errortype": "AccessDeniedException" },
          body: JSON.stringify({ message: "denied" }),
        },
      ],
    });
    const attempt = () => clouds.forCluster("c1", "history");

    expect(await attempt()).toMatchObject({ reason: "cloud-denied", retryAt: Date.now() + failureBackoffMs[0] });
    await attempt();
    expect(requests).toHaveLength(1);

    vi.advanceTimersByTime(failureBackoffMs[0]);
    expect(await attempt()).toMatchObject({ retryAt: Date.now() + failureBackoffMs[1] });
    expect(requests).toHaveLength(2);

    vi.advanceTimersByTime(failureBackoffMs[1]);
    expect(await attempt()).not.toHaveProperty("retryAt");
    vi.advanceTimersByTime(24 * 60 * 60_000);
    await attempt();
    expect(requests).toHaveLength(3);
  });

  it("reads the posture once per connection and again every six hours, and tells the checks", async () => {
    const { clouds, requests, published } = setUp();

    expect(await clouds.posture("c1")).toMatchObject({ state: "ready", report: { clusterName: "prod" } });
    const first = requests.length;

    expect(await clouds.posture("c1")).toMatchObject({ state: "ready" });
    expect(requests).toHaveLength(first);

    await vi.advanceTimersByTimeAsync(postureIntervalMs);
    expect(requests.length).toBe(2 * first);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ state: "ready" });
  });

  it("forgets everything when the cluster disconnects: identity, posture, and the credentials its clients hold", async () => {
    const { clouds, requests, disconnects, made } = setUp();

    await clouds.posture("c1");
    disconnects.get("c1")?.();
    expect(made.destroyed).toBe(1);

    const before = requests.length;

    await vi.advanceTimersByTimeAsync(postureIntervalMs);
    expect(requests).toHaveLength(before);
    expect(await clouds.status("c1")).toMatchObject({ state: "idle" });
  });
});
