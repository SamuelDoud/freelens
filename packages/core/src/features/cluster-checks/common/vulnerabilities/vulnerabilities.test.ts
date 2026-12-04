/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecks } from "../all-checks";
import { parseImageReference } from "./image-reference";
import { clusterVulnerabilityIndex, imageRows } from "./image-rows";
import { VulnerabilityIndex, vulnerabilityReportRef } from "./vulnerability-index";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "../finding";

const vulnerabilities = (critical: number, fixed: boolean) =>
  Array.from({ length: critical }, (_, index) => ({
    vulnerabilityID: `CVE-2024-${index}`,
    severity: "CRITICAL",
    resource: "openssl",
    installedVersion: "3.0.1",
    fixedVersion: fixed ? "3.0.9" : "",
    title: "Something bad",
    score: 9 + index / 100,
  }));

const report = (
  name: string,
  digest: string,
  options: { resourceVersion?: string; critical?: number; fixed?: boolean; workload?: string; tag?: string } = {},
) =>
  ({
    kind: "VulnerabilityReport",
    selfLink: `/apis/aquasecurity.github.io/v1alpha1/namespaces/t29/vulnerabilityreports/${name}`,
    metadata: {
      name,
      namespace: "t29",
      uid: `uid-${name}`,
      resourceVersion: options.resourceVersion ?? "1",
      labels: {
        "trivy-operator.resource.kind": "Deployment",
        "trivy-operator.resource.name": options.workload ?? name,
        "trivy-operator.resource.namespace": "t29",
      },
    },
    report: {
      registry: { server: "index.docker.io" },
      artifact: { repository: "library/nginx", tag: options.tag ?? "1.25", digest },
      updateTimestamp: "2026-12-01T00:00:00Z",
      vulnerabilities: vulnerabilities(options.critical ?? 2, options.fixed ?? true),
    },
  }) as unknown as KubeObject;

const deployment = (name: string, image: string) =>
  ({
    kind: "Deployment",
    selfLink: `/d/${name}`,
    metadata: { name, namespace: "t29", uid: `d-${name}` },
    spec: { template: { spec: { containers: [{ name: "c", image }] } } },
  }) as unknown as KubeObject;

const inputsWith = (reports: KubeObject[], deployments: KubeObject[] = []): CheckInputs =>
  ({
    pods: [],
    services: [],
    ingresses: [],
    ingressClasses: [],
    persistentVolumeClaims: [],
    nodes: [],
    deployments,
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
    objectsOf: (ref) => (ref.kind === vulnerabilityReportRef.kind ? reports : []),
  }) as CheckInputs;

describe("image references", () => {
  it("reads one image the same whichever way it is written", () => {
    expect(parseImageReference("nginx:1.25").name).toBe("docker.io/library/nginx");
    expect(parseImageReference("docker.io/library/nginx:1.25")).toEqual(
      parseImageReference("index.docker.io/library/nginx:1.25"),
    );
    expect(parseImageReference("ghcr.io/acme/app@sha256:aa")).toEqual({
      name: "ghcr.io/acme/app",
      tag: undefined,
      digest: "sha256:aa",
    });
    expect(parseImageReference("localhost:5000/app:v1")).toEqual({
      name: "localhost:5000/app",
      tag: "v1",
      digest: undefined,
    });
  });
});

describe("the vulnerability index", () => {
  it("reads a report once, and again only when its resourceVersion changes", () => {
    const index = new VulnerabilityIndex();
    const reports = [report("a", "sha256:1"), report("b", "sha256:2")];

    index.update(reports);
    index.update(reports);
    index.update([...reports]);

    expect(index.reportsRead).toBe(2);

    index.update([reports[0], report("b", "sha256:2", { resourceVersion: "2" })]);

    expect(index.reportsRead).toBe(3);
  });

  it("forgets the reports that are gone", () => {
    const index = new VulnerabilityIndex();

    index.update([report("a", "sha256:1"), report("b", "sha256:2")]);
    index.update([report("a", "sha256:1")]);

    expect(index.size).toBe(1);
    expect(index.images().map((image) => image.digest)).toEqual(["sha256:1"]);
  });

  it("holds one entry per digest, however many reports scanned it", () => {
    const index = new VulnerabilityIndex();

    index.update(Array.from({ length: 500 }, (_, number) => report(`copy-${number}`, "sha256:same")));

    expect(index.size).toBe(500);
    expect(index.images()).toHaveLength(1);
    expect(index.images()[0].reports).toBe(500);
    expect(index.images()[0].reportedWorkloads.size).toBe(500);
  });

  it("counts only the vulnerabilities that have a fix, and keeps a few", () => {
    const index = new VulnerabilityIndex();

    index.update([report("a", "sha256:1", { critical: 40 }), report("b", "sha256:2", { critical: 40, fixed: false })]);

    const [fixable, unfixable] = [...index.images()].sort((a, b) => b.fixable.critical - a.fixable.critical);

    expect(fixable.fixable.critical).toBe(40);
    expect(fixable.counts.critical).toBe(40);
    expect(fixable.top).toHaveLength(10);
    expect(fixable.top[0].fixedVersion).toBe("3.0.9");
    expect(unfixable.fixable.critical).toBe(0);
  });
});

describe("the check for images with fixable critical vulnerabilities", () => {
  it("gives one finding per image for any number of pods, with its workloads in the evidence", () => {
    const reports = Array.from({ length: 200 }, (_, number) =>
      report(`r-${number}`, "sha256:shared", { workload: `app-${number}` }),
    );
    const found = runChecks(inputsWith(reports, [deployment("web", "nginx:1.25")])).filter(
      (finding) => finding.checkId === "image-fixable-critical-vulnerabilities",
    );

    expect(found).toHaveLength(1);
    expect(found[0].evidence).toContain("and 191 more");
  });

  it("finds each image once, most fixable first, and maps workloads from their templates", () => {
    const reports = [
      ...Array.from({ length: 50 }, (_, number) =>
        report(`shared-${number}`, "sha256:aaa", { workload: `app-${number}`, critical: 3 }),
      ),
      report("other", "sha256:bbb", { workload: "other", critical: 1, tag: "1.24" }),
    ];
    const findings = runChecks(
      inputsWith(reports, [deployment("web", "nginx:1.25"), deployment("pinned", "nginx@sha256:aaa")]),
    ).filter((finding) => finding.checkId === "image-fixable-critical-vulnerabilities");

    const shared = findings.find((finding) => finding.message.startsWith("nginx:1.25"))!;
    const other = findings.find((finding) => finding.message.startsWith("nginx:1.24"))!;

    expect(findings).toHaveLength(2);
    expect(shared.message).toBe("nginx:1.25: 3 critical and 0 high vulnerabilities have a fix, in 52 workloads");
    expect(shared.evidence).toContain("sha256:aaa 3/0");
    expect(shared.evidence).toContain("and 42 more");
    expect(shared.detail).toContain("CVE-2024-2 critical in openssl 3.0.1, fixed in 3.0.9");
    expect(shared.detail?.length).toBeLessThan(2500);
    expect(other.message).toContain("nginx:1.24");
  });

  it("reads each report once across runs, and leaves images without a fix alone", () => {
    const reports = [report("fixed", "sha256:1"), report("none", "sha256:2", { fixed: false })];
    const before = clusterVulnerabilityIndex.reportsRead;

    for (let run = 0; run < 5; run++) {
      const found = runChecks(inputsWith(reports)).filter(
        (finding) => finding.checkId === "image-fixable-critical-vulnerabilities",
      );

      expect(found).toHaveLength(1);
    }

    expect(clusterVulnerabilityIndex.reportsRead - before).toBeLessThanOrEqual(2);
  });

  it("ranks images by fixable critical, then high", () => {
    const index = new VulnerabilityIndex();

    index.update([report("few", "sha256:1", { critical: 1 }), report("many", "sha256:2", { critical: 5, tag: "2" })]);

    expect(
      imageRows(index, { deployments: [], statefulSets: [], daemonSets: [], cronJobs: [] }).map((row) => row.digest),
    ).toEqual(["sha256:2", "sha256:1"]);
  });
});
