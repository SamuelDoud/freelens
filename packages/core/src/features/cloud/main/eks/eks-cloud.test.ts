/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { postureRules } from "../../common/posture-rules";
import { defaultCloudPreferences } from "../../common/preferences";
import { CloudUnavailableError } from "../../common/unavailable";
import { AwsClusterAccess } from "../aws/aws-access";
import { classifyAwsError } from "../aws/aws-errors";
import { fakeCloudFetch, fixture, staticCredentialProviders, testGate } from "../test-utils/cloud-test-kit";
import {
  compareAddonVersions,
  describeEksCluster,
  eksIdentityOf,
  imageBuiltAt,
  readEksInsights,
  readEksPosture,
} from "./eks-cloud";

import type { CloudFeature } from "../../common/clouds";
import type { AwsTarget } from "../../common/target";
import type { FakeRoute } from "../test-utils/cloud-test-kit";

const here = import.meta.dirname;
const json = (name: string) => fixture(here, name);
const server = "https://a0dccd80a04f01705dd065655c30cc3d.yl4.us-west-2.eks.amazonaws.com";
const eksApi = "https://eks\\.us-west-2\\.amazonaws\\.com";

const target: AwsTarget = {
  cloud: "aws",
  provider: "eks",
  clusterName: "prod",
  region: "us-west-2",
  profile: "work",
  source: "kubeconfig",
  tiedBy: "aws eks get-token, profile work",
};

const routes: FakeRoute[] = [
  { method: "GET", url: new RegExp(`^${eksApi}/clusters/prod$`), body: json("describe-cluster.json") },
  { method: "GET", url: new RegExp(`^${eksApi}/cluster-versions\\?`), body: json("describe-cluster-versions.json") },
  { method: "GET", url: new RegExp(`^${eksApi}/clusters/prod/addons(\\?.*)?$`), body: json("list-addons.json") },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/addons/vpc-cni$`),
    body: json("describe-addon-vpc-cni.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/addons/coredns$`),
    body: json("describe-addon-coredns.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/addons/supported-versions\\?.*addonName=vpc-cni`),
    body: json("describe-addon-versions-vpc-cni.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/addons/supported-versions\\?.*addonName=coredns`),
    body: json("describe-addon-versions-coredns.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/node-groups(\\?.*)?$`),
    body: json("list-nodegroups.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/node-groups/standard$`),
    body: json("describe-nodegroup-standard.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/node-groups/spot$`),
    body: json("describe-nodegroup-spot.json"),
  },
  {
    method: "POST",
    url: /^https:\/\/ec2\.us-west-2\.amazonaws\.com\/$/,
    headers: { "content-type": "text/xml" },
    body: json("describe-subnets.xml"),
  },
  { method: "POST", url: new RegExp(`^${eksApi}/clusters/prod/insights$`), body: json("list-insights.json") },
  {
    method: "GET",
    url: new RegExp(`^${eksApi}/clusters/prod/insights/a1b2c3d4-0000-0000-0000-000000000001$`),
    body: json("describe-insight.json"),
  },
];

const setUp = (extraRoutes: FakeRoute[] = [], gateOptions: Parameters<typeof testGate>[0] = {}) => {
  const kit = testGate(gateOptions);
  const { fetch, requests } = fakeCloudFetch([...extraRoutes, ...routes]);
  const access = new AwsClusterAccess({ id: "c1", name: "prod" }, target, {
    gate: kit.gate,
    fetch,
    shellReady: async () => {},
    loadProviders: staticCredentialProviders(),
  });

  return { ...kit, access, requests };
};

const now = Date.UTC(2025, 0, 6);

const defaultsWith = (features: Partial<Record<CloudFeature, boolean>>) => ({
  ...defaultCloudPreferences,
  features: { ...defaultCloudPreferences.features, ...features },
});

describe("EKS through the AWS SDK, on recorded responses", () => {
  it("proves the identity: DescribeCluster's endpoint is the kubeconfig's server", async () => {
    const { access, requests, usage } = setUp();
    const cluster = await describeEksCluster(access, "identity");

    expect(eksIdentityOf(cluster, target, server)).toEqual({
      endpoint: "https://A0DCCD80A04F01705DD065655C30CC3D.yl4.us-west-2.eks.amazonaws.com",
      region: "us-west-2",
      clusterName: "prod",
      account: "012345678910",
      status: { version: "1.29", platformVersion: "eks.13", status: "ACTIVE" },
    });
    expect(requests[0]).toMatchObject({ method: "GET", url: "https://eks.us-west-2.amazonaws.com/clusters/prod" });
    expect(requests[0].headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/eks\/aws4_request/,
    );
    expect(usage.state().recent[0]).toMatchObject({
      operation: "eks:DescribeCluster",
      purpose: "identity",
      billed: false,
      result: "ok",
      clusterName: "prod",
    });
  });

  it("stops at a cluster whose endpoint is not the kubeconfig's", async () => {
    const { access } = setUp();
    const cluster = await describeEksCluster(access, "identity");

    expect(eksIdentityOf(cluster, target, "https://other.yl4.us-west-2.eks.amazonaws.com")).toMatchObject({
      reason: "identity-mismatch",
    });
  });

  it("reads the posture: configuration, version support, add-ons, node groups and subnets", async () => {
    const { access, usage } = setUp();
    const cluster = await describeEksCluster(access, "posture");
    const report = await readEksPosture(access, cluster!, () => now);

    expect(report).toMatchObject({
      provider: "eks",
      clusterName: "prod",
      endpoint: { publicAccess: true, openToInternet: true, publicCidrs: ["0.0.0.0/0"] },
      logging: { enabled: ["authenticator"], disabled: ["api", "audit", "controllerManager", "scheduler"] },
      secretsEncryptedWithOwnKey: false,
      version: {
        current: "1.29",
        support: "standard",
        endOfStandardSupport: 1742688000_000,
        endOfExtendedSupport: 1774224000_000,
        extendedSupportPolicy: true,
      },
      healthIssues: [],
      notes: [],
    });
    expect(report.addons).toEqual([
      {
        name: "vpc-cni",
        version: "v1.16.0-eksbuild.1",
        status: "DEGRADED",
        issues: [
          {
            code: "InsufficientNumberOfReplicas",
            message: "The add-on is unhealthy because it doesn't have the desired number of replicas.",
            resources: 2,
          },
        ],
        newerVersion: "v1.18.10-eksbuild.1",
      },
      { name: "coredns", version: "v1.11.1-eksbuild.9", status: "ACTIVE", issues: [] },
    ]);
    expect(
      report.nodeGroups?.map(({ name, kubernetesVersion, imageBuiltAt: built, status }) => ({
        name,
        kubernetesVersion,
        built,
        status,
      })),
    ).toEqual([
      { name: "standard", kubernetesVersion: "1.27", built: Date.UTC(2024, 0, 10), status: "ACTIVE" },
      { name: "spot", kubernetesVersion: "1.29", built: Date.UTC(2024, 11, 1), status: "DEGRADED" },
    ]);
    // Instance ids are counted, never kept.
    expect(JSON.stringify(report)).not.toMatch(/i-0123456789abcdef/);
    expect(report.subnets).toEqual([
      { id: "subnet-0a1b2c3d4e5f60001", zone: "us-west-2a", cidr: "10.0.0.0/24", totalIps: 251, availableIps: 9 },
      { id: "subnet-0a1b2c3d4e5f60002", zone: "us-west-2b", cidr: "10.0.16.0/20", totalIps: 4091, availableIps: 3912 },
    ]);
    expect(new Set(usage.state().inventory.map(({ operation }) => operation))).toEqual(
      new Set([
        "eks:DescribeCluster",
        "eks:DescribeClusterVersions",
        "eks:ListAddons",
        "eks:DescribeAddon",
        "eks:DescribeAddonVersions",
        "eks:ListNodegroups",
        "eks:DescribeNodegroup",
        "ec2:DescribeSubnets",
      ]),
    );
    expect(usage.state().spentUsd).toBe(0);
  });

  it("gives the posture findings of the report", async () => {
    const { access } = setUp();
    const report = await readEksPosture(access, (await describeEksCluster(access, "posture"))!, () => now);
    const findings = postureRules.flatMap((rule) =>
      rule
        .evaluate(report, now)
        .map((item) => `${rule.id} ${item.subject.kind} ${item.subject.name} ${item.severity ?? rule.severity}`),
    );

    expect(findings).toEqual([
      "cloud-endpoint-open EKSCluster prod warning",
      "cloud-control-plane-logging EKSCluster prod info",
      "cloud-secrets-encryption EKSCluster prod info",
      "cloud-version-support EKSCluster prod warning",
      "cloud-addon-unhealthy Addon vpc-cni warning",
      "cloud-addon-behind Addon vpc-cni info",
      "cloud-node-group-unhealthy NodeGroup spot warning",
      "cloud-node-group-behind NodeGroup standard info",
      "cloud-node-image-age NodeGroup standard warning",
      "cloud-ip-capacity Subnet subnet-0a1b2c3d4e5f60001 critical",
    ]);
  });

  it("reads the rest when a part is denied, and says which", async () => {
    const { access } = setUp([
      {
        method: "POST",
        url: /^https:\/\/ec2\.us-west-2\.amazonaws\.com\/$/,
        status: 403,
        headers: { "content-type": "text/xml" },
        body: json("unauthorized-operation.xml"),
      },
    ]);
    const report = await readEksPosture(access, (await describeEksCluster(access, "posture"))!, () => now);

    expect(report.subnets).toBeUndefined();
    expect(report.addons).toHaveLength(2);
    expect(report.notes).toEqual([
      "The subnets' free addresses were not read: AWS denied ec2:DescribeSubnets to the profile work: grant ec2:DescribeSubnets.",
    ]);
  });

  it("reads the upgrade insights for the target version, and the details of those not passing", async () => {
    const { access, requests } = setUp();
    const { insights, notes } = await readEksInsights(access, "1.30");
    const list = requests.find(({ url }) => url.endsWith("/clusters/prod/insights"));

    expect(JSON.parse(list?.body ?? "{}")).toEqual({
      filter: { categories: ["UPGRADE_READINESS"], kubernetesVersions: ["1.30"] },
      maxResults: 100,
    });
    expect(notes).toEqual([]);
    expect(insights).toEqual([
      {
        id: "a1b2c3d4-0000-0000-0000-000000000001",
        provider: "eks",
        title: "Deprecated APIs removed in Kubernetes v1.30",
        category: "UPGRADE_READINESS",
        status: "warning",
        description: "Deprecated API usage detected within last 30 days and your cluster is on Kubernetes v1.29.",
        recommendation:
          "Update manifests and API clients to use newer Kubernetes APIs if applicable before upgrading to Kubernetes v1.30.",
        kubernetesVersion: "1.30",
        deprecations: [
          {
            api: "/apis/flowcontrol.apiserver.k8s.io/v1beta2/flowschemas",
            replacement: "/apis/flowcontrol.apiserver.k8s.io/v1beta3/flowschemas",
            stopServingVersion: "1.29",
            clients: [
              {
                userAgent: "kube-controller-manager/v1.27.8 (linux/amd64) kubernetes/f0c0cb4",
                requests: 7,
                lastRequest: 1733097600_000,
              },
              { userAgent: "helm/v3.9.0", requests: 120, lastRequest: 1733184000_000 },
            ],
          },
        ],
      },
      expect.objectContaining({ title: "Kubelet version skew", status: "passing", deprecations: [] }),
    ]);
    expect(requests.filter(({ url }) => /\/insights\/a1b2c3d4/.test(url))).toHaveLength(1);
  });

  it("refuses, before it reaches the network or the credentials, a command that is not on the list", async () => {
    const { access, requests, usage } = setUp();
    const { UpdateClusterConfigCommand } = await import("@aws-sdk/client-eks");
    const eks = await access.eks("posture");

    await expect(eks.send(new UpdateClusterConfigCommand({ name: "prod" }))).rejects.toThrow(/read-only list/);
    expect(requests).toHaveLength(0);
    expect(usage.state().recent[0]).toMatchObject({
      result: "refused",
      operation: "EKSClient.UpdateClusterConfigCommand",
    });
  });

  it("refuses a read for a purpose it is not listed for", async () => {
    const { access, requests } = setUp();
    const { ListInsightsCommand } = await import("@aws-sdk/client-eks");
    const eks = await access.eks("posture");

    await expect(eks.send(new ListInsightsCommand({ clusterName: "prod" }))).rejects.toThrow(/for Posture checks/);
    expect(requests).toHaveLength(0);
  });

  it("makes no call while the feature is off", async () => {
    const { access, requests } = setUp([], {
      preferences: () => ({ ...defaultsWith({ posture: false }) }),
    });

    await expect(describeEksCluster(access, "posture")).rejects.toBeInstanceOf(CloudUnavailableError);
    expect(requests).toHaveLength(0);
  });

  it("names the missing permission when AWS denies a call", async () => {
    const { access } = setUp([
      {
        method: "GET",
        url: new RegExp(`^${eksApi}/clusters/prod$`),
        status: 403,
        headers: { "x-amzn-errortype": "AccessDeniedException" },
        body: JSON.stringify({ message: "User is not authorized to perform: eks:DescribeCluster" }),
      },
    ]);
    const error = await describeEksCluster(access, "identity").catch((caught: unknown) => caught);

    expect(classifyAwsError(error, target, "eks:DescribeCluster")).toEqual({
      reason: "cloud-denied",
      message: "AWS denied eks:DescribeCluster to the profile work: grant eks:DescribeCluster.",
    });
  });
});

describe("EKS versions and images", () => {
  it("orders add-on versions by their numbers", () => {
    expect(["v1.18.3-eksbuild.2", "v1.18.10-eksbuild.1", "v1.9.0-eksbuild.1"].sort(compareAddonVersions)).toEqual([
      "v1.9.0-eksbuild.1",
      "v1.18.3-eksbuild.2",
      "v1.18.10-eksbuild.1",
    ]);
  });

  it("reads a node image's build date from its release version when it carries one", () => {
    expect(imageBuiltAt("1.30.0-20240625")).toBe(Date.UTC(2024, 5, 25));
    expect(imageBuiltAt("2024.06.25")).toBe(Date.UTC(2024, 5, 25));
    expect(imageBuiltAt("1.20.3-5d9ac849")).toBeUndefined();
    expect(imageBuiltAt("ami-0123456789abcdef0")).toBeUndefined();
  });
});
