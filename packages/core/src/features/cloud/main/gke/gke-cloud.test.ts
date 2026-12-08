/**
 * @vitest-environment node
 */

/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { postureRules } from "../../common/posture-rules";
import { GcpClusterAccess } from "../gcp/gcp-access";
import { fakeCloudFetch, fixture, testGate } from "../test-utils/cloud-test-kit";
import { findGkeCluster, readGkeInsights, readGkePosture } from "./gke-cloud";

import type { GcpTarget } from "../../common/target";
import type { CommandResult } from "../run-command";
import type { FakeRoute } from "../test-utils/cloud-test-kit";
import type { GkeCluster } from "./gke-cloud";

const here = import.meta.dirname;
const now = Date.UTC(2025, 0, 6);
const container = "https://container\\.googleapis\\.com/v1/projects/my-project-1/locations";

const target: GcpTarget = {
  cloud: "gcp",
  provider: "gke",
  project: "my-project-1",
  location: "europe-west1-b",
  clusterName: "web",
  applicationDefault: false,
  env: { CLOUDSDK_CORE_ACCOUNT: "me@example.com" },
  source: "kubeconfig",
  tiedBy: "gke-gcloud-auth-plugin, account me@example.com",
};

const routes: FakeRoute[] = [
  { method: "GET", url: new RegExp(`^${container}/europe-west1-b/clusters/web$`), body: fixture(here, "cluster.json") },
  { method: "GET", url: new RegExp(`^${container}/-/clusters$`), body: fixture(here, "clusters-list.json") },
  {
    method: "GET",
    url: new RegExp(`^${container}/europe-west1-b/clusters/web:fetchClusterUpgradeInfo$`),
    body: fixture(here, "upgrade-info.json"),
  },
  {
    method: "GET",
    url: new RegExp(`^${container}/europe-west1-b/clusters/web/nodePools$`),
    body: fixture(here, "node-pools.json"),
  },
  {
    method: "GET",
    url: /^https:\/\/recommender\.googleapis\.com\/v1\/projects\/my-project-1\/locations\/europe-west1-b\/insightTypes\/google\.container\.DiagnosisInsight\/insights\?pageSize=50$/,
    body: fixture(here, "insights.json"),
  },
];

const configHelper = (expiresAt: number): CommandResult => ({
  code: 0,
  stdout: JSON.stringify({
    credential: { access_token: "ya29.token", token_expiry: new Date(expiresAt).toISOString() },
  }),
  stderr: "",
  timedOut: false,
});

const setUp = (
  options: { target?: GcpTarget; routes?: FakeRoute[]; gcloud?: () => CommandResult; clock?: { now: number } } = {},
) => {
  const clock = options.clock ?? { now };
  const kit = testGate({ now: () => clock.now });
  const { fetch, requests } = fakeCloudFetch([...(options.routes ?? []), ...routes]);
  const runs: { command: string; args: readonly string[]; env: Readonly<Record<string, string | undefined>> }[] = [];
  const access = new GcpClusterAccess({ id: "c1", name: "web" }, options.target ?? target, {
    gate: kit.gate,
    fetch,
    run: async (command, args, { env }) => {
      runs.push({ command, args, env });

      return options.gcloud?.() ?? configHelper(clock.now + 3_600_000);
    },
    env: () => ({ PATH: "/usr/bin" }),
    shellReady: async () => {},
    exists: () => false,
    platform: "linux",
    now: () => clock.now,
  });

  return { ...kit, access, requests, runs, clock };
};

describe("GKE through the Container API, on recorded responses", () => {
  it("proves the identity: the cluster's endpoint is the kubeconfig's, public or private", async () => {
    const { access } = setUp();

    expect(await findGkeCluster(access, "https://34.1.2.3")).toMatchObject({
      identity: {
        endpoint: "34.1.2.3",
        project: "my-project-1",
        location: "europe-west1-b",
        region: "europe-west1",
        clusterName: "web",
        status: { version: "1.29.10-gke.1227000", releaseChannel: "REGULAR", status: "RUNNING" },
      },
    });
    expect(await findGkeCluster(access, "https://10.128.0.2")).toHaveProperty("identity");
  });

  it("stops at a cluster whose endpoint is not the kubeconfig's", async () => {
    const { access } = setUp();

    expect(await findGkeCluster(access, "https://34.9.9.9")).toMatchObject({ reason: "identity-mismatch" });
  });

  it("finds a renamed context's cluster by its endpoint, in its own project only", async () => {
    const { access, requests } = setUp({ target: { ...target, location: undefined, clusterName: undefined } });

    expect(await findGkeCluster(access, "https://34.1.2.3")).toMatchObject({ identity: { clusterName: "web" } });
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual([
      "/v1/projects/my-project-1/locations/-/clusters",
    ]);
  });

  it("asks gcloud for a token with the plugin's account, never with a prompt, and keeps it only until it expires", async () => {
    const clock = { now };
    const { access, runs, requests } = setUp({ clock });

    await findGkeCluster(access, "https://34.1.2.3");
    await findGkeCluster(access, "https://34.1.2.3");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      command: "gcloud",
      args: ["config", "config-helper", "--format=json"],
      env: { PATH: "/usr/bin", CLOUDSDK_CORE_ACCOUNT: "me@example.com", CLOUDSDK_CORE_DISABLE_PROMPTS: "1" },
    });
    expect(requests[0].headers.authorization).toBe("Bearer ya29.token");

    clock.now += 3_600_000;
    await findGkeCluster(access, "https://34.1.2.3");
    expect(runs).toHaveLength(2);
  });

  it("asks for Application Default Credentials when the plugin uses them, and keeps no token without an expiry", async () => {
    const { access, runs } = setUp({
      target: { ...target, applicationDefault: true },
      gcloud: () => ({ code: 0, stdout: "ya29.adc\n", stderr: "", timedOut: false }),
    });

    await findGkeCluster(access, "https://34.1.2.3");
    await findGkeCluster(access, "https://34.1.2.3");
    expect(runs.map(({ args }) => args.join(" "))).toEqual([
      "auth application-default print-access-token",
      "auth application-default print-access-token",
    ]);
  });

  it("gives the command to sign in again, and gcloud's stderr without secrets, when its sign-in expired", async () => {
    const { access, requests } = setUp({
      gcloud: () => ({
        code: 1,
        stdout: "",
        stderr:
          "ERROR: (gcloud.config.config-helper) There was a problem refreshing your current auth tokens: Reauthentication failed. cannot prompt during non-interactive execution.\nrefresh_token=1//0gAbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        timedOut: false,
      }),
    });

    expect(await findGkeCluster(access, "https://34.1.2.3")).toEqual({
      reason: "credentials-expired",
      message: "gcloud could not hand out a token for the plugin's account.",
      fix: { kind: "command", text: "gcloud auth login" },
      stderr:
        "ERROR: (gcloud.config.config-helper) There was a problem refreshing your current auth tokens: Reauthentication failed. cannot prompt during non-interactive execution.\nrefresh_token=[redacted]",
    });
    expect(requests).toHaveLength(0);
  });

  it("names the role to grant when Google Cloud denies the call", async () => {
    const { access } = setUp({
      routes: [
        {
          method: "GET",
          url: new RegExp(`^${container}/europe-west1-b/clusters/web$`),
          status: 403,
          body: JSON.stringify({
            error: { code: 403, message: "Required 'container.clusters.get' permission", status: "PERMISSION_DENIED" },
          }),
        },
      ],
    });

    expect(await findGkeCluster(access, "https://34.1.2.3")).toEqual({
      reason: "cloud-denied",
      message:
        "Google Cloud denied the call: grant container.clusters.get. Required 'container.clusters.get' permission",
    });
  });

  it("reads the posture: endpoint, logging, encryption, support, paused upgrades, node pools and pod range", async () => {
    const { access, usage } = setUp();
    const cluster = JSON.parse(fixture(here, "cluster.json")) as GkeCluster;
    const report = await readGkePosture(access, cluster, () => now);

    expect(report).toMatchObject({
      provider: "gke",
      clusterName: "web",
      location: "europe-west1-b",
      endpoint: { publicAccess: true, openToInternet: true, publicCidrs: ["0.0.0.0/0"] },
      logging: { disabled: ["APISERVER", "SCHEDULER", "CONTROLLER_MANAGER"] },
      secretsEncryptedWithOwnKey: false,
      version: { current: "1.29.10-gke.1227000", support: "standard", endOfStandardSupport: Date.UTC(2025, 0, 31) },
      upgrades: { releaseChannel: "REGULAR", paused: true, pausedReasons: ["MAINTENANCE_EXCLUSION_NO_MINOR_UPGRADES"] },
      podRangeUtilization: 0.86,
      notes: [],
    });
    expect(report.nodeGroups?.map(({ name, status, autoUpgrade }) => ({ name, status, autoUpgrade }))).toEqual([
      { name: "default-pool", status: "RUNNING", autoUpgrade: true },
      { name: "gpu-pool", status: "RUNNING_WITH_ERROR", autoUpgrade: false },
    ]);
    expect(usage.state().spentUsd).toBe(0);

    const findings = postureRules.flatMap((rule) =>
      rule
        .evaluate(report, now)
        .map((item) => `${rule.id} ${item.subject.kind} ${item.subject.name} ${item.severity ?? rule.severity}`),
    );

    expect(findings).toEqual([
      "cloud-endpoint-open GKECluster web warning",
      "cloud-control-plane-logging GKECluster web info",
      "cloud-secrets-encryption GKECluster web info",
      "cloud-version-support GKECluster web warning",
      "cloud-upgrades-paused GKECluster web info",
      "cloud-node-group-unhealthy NodePool gpu-pool warning",
      "cloud-node-group-behind NodePool default-pool info",
      "cloud-ip-capacity GKECluster web warning",
    ]);
  });

  it("reads the deprecation insights of this cluster only, active ones, with the clients that call the APIs", async () => {
    const { access } = setUp();
    const { insights, notes } = await readGkeInsights(access, { location: "europe-west1-b", name: "web" });

    expect(notes).toEqual([]);
    expect(insights).toEqual([
      {
        id: "projects/123456789012/locations/europe-west1-b/insightTypes/google.container.DiagnosisInsight/insights/0f1e2d3c-0000-0000-0000-000000000001",
        provider: "gke",
        title: "DEPRECATION_K8S_1_30_API",
        category: "RELIABILITY",
        status: "error",
        description:
          "Your cluster uses Kubernetes APIs that are removed in 1.30. Migrate the clients before upgrading.",
        kubernetesVersion: "1.30",
        deprecations: [
          {
            api: "/apis/flowcontrol.apiserver.k8s.io/v1beta2/flowschemas",
            replacement: "flowcontrol.apiserver.k8s.io/v1beta3",
            stopServingVersion: "1.29",
            clients: [
              { userAgent: "cluster-autoscaler/v1.27.3", requests: 432, lastRequest: Date.UTC(2025, 0, 5, 10) },
            ],
          },
        ],
      },
    ]);
  });
});
