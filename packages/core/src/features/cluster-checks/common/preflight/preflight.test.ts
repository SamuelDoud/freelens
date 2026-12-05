/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { TooLargeWhenUnpackedError } from "../../../../common/utils/inflate-gzip-capped";
import { runChecks } from "../all-checks";
import { lastAppliedApiVersion, objectsOfManifest, parseDeprecatedApiMetric } from "./api-usage";
import { decodeReleaseManifest, deployedReleases } from "./helm-release";
import { nextMinor, parseMinorVersion } from "./kubernetes-version";
import { preflightChecks } from "./preflight-checks";
import { removedBy } from "./removed-apis";

import type { KubeObject } from "@freelensapp/kube-object";

import type { PreflightInputs } from "./preflight-checks";

const object = (
  kind: string,
  name: string,
  fields: Record<string, unknown> = {},
  metadata: Record<string, unknown> = {},
) =>
  ({
    kind,
    metadata: { name, namespace: "t29", uid: `${kind}-${name}`, ...metadata },
    selfLink: `/x/${kind}/${name}`,
    ...fields,
  }) as unknown as KubeObject;

const applied = (apiVersion: string) => ({
  annotations: {
    "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({ apiVersion, kind: "X", spec: {} }),
  },
});

const preflight = (target: string, given: Partial<PreflightInputs> = {}) => {
  const inputs: PreflightInputs = {
    pods: [],
    services: [],
    ingresses: [],
    ingressClasses: [],
    persistentVolumeClaims: [],
    nodes: [],
    deployments: [],
    statefulSets: [],
    cronJobs: [],
    horizontalPodAutoscalers: [],
    podDisruptionBudgets: [],
    networkPolicies: [],
    validatingWebhookConfigurations: [],
    mutatingWebhookConfigurations: [],
    configMaps: [],
    secrets: [],
    daemonSets: [],
    now: 0,
    target: parseMinorVersion(target)!,
    helmUses: [],
    apiServices: [],
    persistentVolumes: [],
    podSecurityPolicies: [],
    ...given,
  };

  return runChecks(inputs as never, preflightChecks as never).map(
    (finding) => `${finding.severity} ${finding.checkId} ${finding.kind}/${finding.name}: ${finding.message}`,
  );
};

describe("the table of removed APIs", () => {
  it("knows what each release removed, and nothing before", () => {
    const target = (version: string) => parseMinorVersion(version)!;

    expect(removedBy("batch/v1beta1", "CronJob", target("1.24"))).toBeUndefined();
    expect(removedBy("batch/v1beta1", "CronJob", target("1.25"))?.replacement).toBe("batch/v1");
    expect(removedBy("batch/v1beta1", "CronJob", target("1.31"))).toBeDefined();
    expect(removedBy("batch/v1", "CronJob", target("1.31"))).toBeUndefined();
    expect(removedBy("batch/v1beta1", "Job", target("1.31"))).toBeUndefined();
  });

  it("steps to the next minor", () => {
    expect(nextMinor(parseMinorVersion("v1.29.4+k3s1")!)).toEqual({ major: 1, minor: 30 });
  });
});

describe("removed APIs found in what was applied", () => {
  it("reads the apiVersion of the last apply, and reports what the target removes", () => {
    const cronJob = object("CronJob", "nightly", {}, applied("batch/v1beta1"));
    const ingress = object("Ingress", "web", {}, applied("networking.k8s.io/v1"));

    expect(lastAppliedApiVersion(cronJob)).toBe("batch/v1beta1");
    expect(preflight("1.25", { cronJobs: [cronJob], ingresses: [ingress] })).toEqual([
      "critical preflight-removed-api-applied CronJob/nightly: Applied as batch/v1beta1, removed in 1.25: use batch/v1",
    ]);
    expect(preflight("1.24", { cronJobs: [cronJob] })).toEqual([]);
  });

  it("finds a Secret applied with an old version without reading its data", () => {
    const secret = object("Secret", "s", {}, applied("v1beta1.example/x"));

    expect(preflight("1.31", { secrets: [secret] })).toEqual([]);
  });
});

describe("removed APIs found in Helm releases", () => {
  const record = (version: number, status: string, manifest: string, kind: "Secret" | "ConfigMap" = "Secret") => {
    const packed = gzipSync(Buffer.from(JSON.stringify({ manifest }))).toString("base64");

    return object(
      kind,
      `sh.helm.release.v1.app.v${version}`,
      { data: { release: kind === "Secret" ? Buffer.from(packed).toString("base64") : packed } },
      { labels: { owner: "helm", name: "app", version: String(version), status } },
    );
  };
  const manifest =
    "---\napiVersion: batch/v1beta1\nkind: CronJob\nmetadata:\n  name: report\n  labels:\n    a: b\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: web\n";

  it("picks the deployed revision from labels alone", () => {
    const holders = [record(1, "superseded", manifest), record(2, "deployed", manifest), record(3, "failed", manifest)];

    expect(deployedReleases(holders).map((each) => each.revision)).toEqual([2]);
  });

  it("decodes a Secret and a ConfigMap, and lists the objects of the manifest", async () => {
    for (const kind of ["Secret", "ConfigMap"] as const) {
      expect(await decodeReleaseManifest(record(1, "deployed", manifest, kind))).toEqual([
        { apiVersion: "batch/v1beta1", kind: "CronJob", name: "report" },
        { apiVersion: "v1", kind: "Service", name: "web" },
      ]);
    }
  });

  it("reports the object of a release that the target removes", async () => {
    const holder = record(2, "deployed", manifest);
    const [release] = deployedReleases([holder]);
    const [removed] = (await decodeReleaseManifest(holder)).filter((each) => each.kind === "CronJob");

    expect(
      preflight("1.25", {
        helmUses: [{ holder, release: release.release, revision: release.revision, object: removed }],
      }),
    ).toEqual([
      "critical preflight-removed-api-helm Secret/sh.helm.release.v1.app.v2: Release app (revision 2) has CronJob report as batch/v1beta1, removed in 1.25: use batch/v1",
    ]);
  });

  it("refuses a release that unpacks past the cap, and stops decoding when aborted", async () => {
    const bomb = object(
      "ConfigMap",
      "sh.helm.release.v1.bomb.v1",
      { data: { release: gzipSync(Buffer.alloc(64 * 1024 * 1024, "a")).toString("base64") } },
      { labels: { owner: "helm", name: "bomb", version: "1", status: "deployed" } },
    );
    await expect(decodeReleaseManifest(bomb)).rejects.toBeInstanceOf(TooLargeWhenUnpackedError);

    const controller = new AbortController();

    controller.abort();
    await expect(decodeReleaseManifest(bomb, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reads names in a manifest without parsing it", () => {
    expect(objectsOfManifest('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "quoted"\n')).toEqual([
      { apiVersion: "v1", kind: "ConfigMap", name: "quoted" },
    ]);
  });
});

describe("removed APIs the API server saw requested", () => {
  const metrics = [
    "# HELP apiserver_requested_deprecated_apis Gauge of deprecated APIs that have been requested.",
    'apiserver_requested_deprecated_apis{group="batch",removed_release="1.25",resource="cronjobs",subresource="",version="v1beta1"} 1',
    'apiserver_requested_deprecated_apis{group="policy",removed_release="1.25",resource="podsecuritypolicies",subresource="",version="v1beta1"} 1',
    'apiserver_requested_deprecated_apis{group="flowcontrol.apiserver.k8s.io",removed_release="1.32",resource="flowschemas",subresource="",version="v1beta3"} 1',
    "apiserver_request_total 5",
  ].join("\n");

  it("reports the series the target removes, and no other", () => {
    const requests = parseDeprecatedApiMetric(metrics);

    expect(requests).toHaveLength(3);
    expect(preflight("1.26", { deprecatedApiRequests: requests }).filter((line) => line.includes("requests"))).toEqual([
      "critical preflight-removed-api-requests APIRequest/batch/v1beta1/cronjobs: Requests to batch/v1beta1 cronjobs, removed in 1.25",
      "critical preflight-removed-api-requests APIRequest/policy/v1beta1/podsecuritypolicies: Requests to policy/v1beta1 podsecuritypolicies, removed in 1.25",
    ]);
  });

  it("says nothing when the metric cannot be read", () => {
    expect(preflight("1.40", { deprecatedApiRequests: undefined })).toEqual([]);
  });
});

describe("version skew and what is removed from nodes", () => {
  const node = (name: string, kubelet: string, runtime = "containerd://1.7") =>
    object("Node", name, {
      status: { nodeInfo: { kubeletVersion: kubelet, kubeProxyVersion: kubelet, containerRuntimeVersion: runtime } },
    });

  it("flags one finding per kubelet version, beyond the supported skew only", () => {
    const nodes = [node("a", "v1.26.1"), node("b", "v1.26.1"), node("c", "v1.29.0")];

    expect(preflight("1.30", { nodes })).toEqual([
      "critical preflight-kubelet-skew Node/a: kubelet v1.26.1 on a, b would be 4 minor versions behind 1.30",
      "critical preflight-kube-proxy-skew Node/a: kube-proxy v1.26.1 on a, b would be 4 minor versions behind 1.30",
    ]);
    expect(preflight("1.29", { nodes })).toEqual([
      "warning preflight-kubelet-skew Node/a: kubelet v1.26.1 on a, b would be 3 minor versions behind 1.29",
      "warning preflight-kube-proxy-skew Node/a: kube-proxy v1.26.1 on a, b would be 3 minor versions behind 1.29",
    ]);
  });

  it("flags nodes on dockershim once the target removes it", () => {
    const nodes = [node("a", "v1.23.0", "docker://20.10"), node("b", "v1.23.0", "docker://20.10")];

    expect(preflight("1.24", { nodes })).toEqual([
      "critical preflight-dockershim Node/a: a, b run Docker Engine through dockershim",
    ]);
    expect(preflight("1.23", { nodes })).toEqual([]);
  });
});

describe("what an upgrade cannot do", () => {
  it("finds an unavailable APIService and a PDB that allows no disruption", () => {
    const apiService = object("APIService", "v1beta1.metrics.k8s.io", {
      spec: { service: { name: "metrics-server" } },
      status: {
        conditions: [{ type: "Available", status: "False", reason: "MissingEndpoints", message: "no endpoints" }],
      },
    });
    const budget = object("PodDisruptionBudget", "api", { status: { expectedPods: 2, disruptionsAllowed: 0 } });

    expect(preflight("1.30", { apiServices: [apiService], podDisruptionBudgets: [budget] })).toEqual([
      "critical preflight-apiservice-unavailable APIService/v1beta1.metrics.k8s.io: Not available: MissingEndpoints no endpoints",
      "warning pdb-blocks-evictions PodDisruptionBudget/api: 0 of 2 pods may be evicted",
    ]);
  });

  it("finds a webhook whose Service has no ready pod", () => {
    const service = object("Service", "hook", { spec: { selector: { app: "hook" } } });
    const pod = object(
      "Pod",
      "hook-1",
      { status: { conditions: [{ type: "Ready", status: "False" }] } },
      { labels: { app: "hook" } },
    );
    const webhook = object("ValidatingWebhookConfiguration", "policy", {
      webhooks: [
        { name: "check.example", failurePolicy: "Fail", clientConfig: { service: { namespace: "t29", name: "hook" } } },
      ],
    });

    expect(preflight("1.30", { services: [service], pods: [pod], validatingWebhookConfigurations: [webhook] })).toEqual(
      [
        "critical preflight-webhook-no-ready-backend ValidatingWebhookConfiguration/policy: Webhook check.example: no ready pod behind t29/hook (failurePolicy Fail)",
      ],
    );
  });

  it("finds PodSecurityPolicies and removed volume plugins", () => {
    const policy = object("PodSecurityPolicy", "restricted");
    const volume = object("PersistentVolume", "old", { spec: { glusterfs: { path: "x" } } });
    const deployment = object("Deployment", "d", {
      spec: { template: { spec: { volumes: [{ name: "v", rbd: {} }] } } },
    });

    expect(
      preflight("1.25", { podSecurityPolicies: [policy], persistentVolumes: [volume], deployments: [deployment] }),
    ).toEqual([
      "critical preflight-pod-security-policy PodSecurityPolicy/restricted: A PodSecurityPolicy, which the target no longer serves",
    ]);
    expect(preflight("1.31", { persistentVolumes: [volume], deployments: [deployment] })).toEqual([
      "critical preflight-removed-volume-plugin Deployment/d: Uses the volume plugin rbd (removed in 1.31)",
      "critical preflight-removed-volume-plugin PersistentVolume/old: Uses the volume plugin glusterfs (removed in 1.26)",
    ]);
  });
});

describe("add-ons", () => {
  it("names the add-ons it recognises, their versions and where to check compatibility", () => {
    const deployment = (name: string, image: string) =>
      object("Deployment", name, { spec: { template: { spec: { containers: [{ name: "c", image }] } } } });
    const found = preflight("1.30", {
      deployments: [
        deployment("coredns", "registry.k8s.io/coredns/coredns:v1.10.1"),
        deployment("ingress", "registry.k8s.io/ingress-nginx/controller:v1.9.4@sha256:abc"),
        deployment("app", "nginx:1.25"),
      ],
    });

    expect(found).toHaveLength(2);
    expect(found[0]).toContain("CoreDNS v1.10.1: confirm it supports Kubernetes 1.30, https://github.com/coredns");
    expect(found[1]).toContain("ingress-nginx v1.9.4");
  });
});
