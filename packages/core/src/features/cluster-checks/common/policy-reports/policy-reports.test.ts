/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecksDetailed } from "../all-checks";
import { policyReportChecks } from "./policy-report-check";
import {
  clusterPolicyRef,
  maxKeptFindings,
  PolicyReportIndex,
  policyReportRefs,
  severityOfResult,
} from "./policy-report-index";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "../finding";

interface Result {
  policy: string;
  rule?: string;
  result: string;
  severity?: string;
  message?: string;
}

let serial = 0;

const report = (
  kind: string,
  name: string,
  results: Result[],
  options: { resourceVersion?: string; group?: string; scope?: object | null; namespace?: string } = {},
) =>
  ({
    kind,
    selfLink: `/r/${name}`,
    metadata: {
      name,
      namespace: kind.startsWith("Cluster") ? undefined : (options.namespace ?? "t210"),
      uid: `report-${name}-${++serial}`,
      resourceVersion: options.resourceVersion ?? "1",
      ownerReferences: [{ apiVersion: "v1", kind: "Pod", name: `pod-${name}`, uid: `pod-uid-${name}` }],
    },
    ...(options.scope === null
      ? {}
      : {
          scope: options.scope ?? {
            apiVersion: "v1",
            kind: "Pod",
            name: `pod-${name}`,
            namespace: "t210",
            uid: `pod-uid-${name}`,
          },
        }),
    results: results.map((result) => ({ rule: "rule", ...result })),
  }) as unknown as KubeObject;

const policy = (name: string, description: string) =>
  ({
    kind: "ClusterPolicy",
    selfLink: `/p/${name}`,
    metadata: { name, annotations: { "policies.kyverno.io/description": description } },
  }) as unknown as KubeObject;

const inputsOf = (byKind: Record<string, KubeObject[]>): CheckInputs =>
  ({
    now: 0,
    objectsOf: (ref: { kind: string; apiVersion?: string }) =>
      byKind[`${ref.apiVersion?.split("/")[0]}/${ref.kind}`] ?? [],
  }) as unknown as CheckInputs;

const run = (byKind: Record<string, KubeObject[]>) => runChecksDetailed(inputsOf(byKind), policyReportChecks);

describe("policy report findings", () => {
  it("keeps fail, warn and error results, and only counts pass and skip", () => {
    const index = new PolicyReportIndex();

    index.update([
      report("PolicyReport", "a", [
        { policy: "require-labels", result: "fail", severity: "medium", message: "no team label" },
        { policy: "no-latest", result: "pass" },
        { policy: "no-latest", rule: "other", result: "skip" },
        { policy: "disallow-root", result: "warn", message: "runs as root" },
        { policy: "broken", result: "error", message: "bad variable" },
      ]),
    ]);

    const { findings } = index.findings();

    expect(findings.map((finding) => finding.message)).toEqual([
      "require-labels / rule: no team label",
      "disallow-root / rule: runs as root",
      "broken / rule: the policy failed to run: bad variable",
    ]);
    expect(index.counts()).toEqual({ reports: 1, passed: 1, skipped: 1 });
  });

  it("maps severities as specified", () => {
    expect(severityOfResult("fail", "critical")).toBe("critical");
    expect(severityOfResult("fail", "high")).toBe("critical");
    expect(severityOfResult("fail", "medium")).toBe("warning");
    expect(severityOfResult("fail", "")).toBe("warning");
    expect(severityOfResult("fail", "low")).toBe("info");
    expect(severityOfResult("fail", "info")).toBe("info");
    expect(severityOfResult("warn", "high")).toBe("warning");
    expect(severityOfResult("error", "high")).toBe("warning");
  });

  it("attaches findings to the scope object, with the policy, rule and description", () => {
    const outcome = run({
      "wgpolicyk8s.io/PolicyReport": [
        report("PolicyReport", "a", [{ policy: "p", rule: "r", result: "fail", severity: "high", message: "m" }]),
      ],
      "kyverno.io/ClusterPolicy": [policy("p", "Pods must be good.")],
    });
    const [finding] = outcome.findings;

    expect(finding).toMatchObject({
      checkId: "policy-report-violations",
      severity: "critical",
      kind: "Pod",
      name: "pod-a",
      namespace: "t210",
      uid: "pod-uid-a",
      selfLink: "/api/v1/namespaces/t210/pods/pod-a",
      message: "p / r: m",
    });
    expect(finding.detail).toContain("Pods must be good.");
  });

  it("reads both report API groups and deduplicates by object, policy and rule", () => {
    const wg = report("PolicyReport", "a", [{ policy: "p", result: "fail", message: "m" }]);
    const open = report(
      "Report",
      "b",
      [
        { policy: "p", result: "fail", message: "m" },
        { policy: "q", result: "fail", message: "n" },
      ],
      { scope: { apiVersion: "v1", kind: "Pod", name: "pod-a", namespace: "t210", uid: "pod-uid-a" } },
    );
    const { findings } = run({ "wgpolicyk8s.io/PolicyReport": [wg], "openreports.io/Report": [open] });

    expect(findings.map((finding) => finding.message).sort()).toEqual(["p / rule: m", "q / rule: n"]);
  });

  it("reads cluster-scoped reports and reports without a scope", () => {
    const cluster = report("ClusterPolicyReport", "c", [{ policy: "p", result: "fail" }], {
      scope: { apiVersion: "v1", kind: "Namespace", name: "t210", uid: "ns-uid" },
    });
    const unscoped = report("PolicyReport", "d", [{ policy: "p", result: "fail" }], { scope: null });
    const { findings } = run({
      "wgpolicyk8s.io/ClusterPolicyReport": [cluster],
      "wgpolicyk8s.io/PolicyReport": [unscoped],
    });

    expect(findings.find((finding) => finding.kind === "Namespace")).toMatchObject({
      uid: "ns-uid",
      selfLink: "/api/v1/namespaces/t210",
    });
    expect(findings.find((finding) => finding.name === "pod-d")?.uid).toBe("pod-uid-d");
  });

  it("finds nothing, and does no work, when the cluster serves no report kind", () => {
    const outcome = run({});

    expect(outcome.findings).toEqual([]);
    expect(outcome.stats.get("policy-report-violations")?.errorCount).toBe(0);
    expect(policyReportRefs).toHaveLength(4);
    expect(clusterPolicyRef.kind).toBe("ClusterPolicy");
  });

  it("reads a report again only when its resourceVersion changes, and forgets reports that go", () => {
    const index = new PolicyReportIndex();
    const reports = Array.from({ length: 200 }, (_, i) =>
      report("PolicyReport", `r${i}`, [{ policy: "p", result: "fail" }]),
    );

    index.update(reports);
    index.update(reports);
    expect(index.reportsRead).toBe(200);

    index.update([...reports.slice(1), report("PolicyReport", "r0", [], { resourceVersion: "2" })]);
    expect(index.reportsRead).toBe(201);
    expect(index.findings().findings).toHaveLength(199);

    index.update(reports.slice(0, 10));
    expect(index.size).toBe(10);
  });

  it("keeps the most severe findings over the bound and says how many there were", () => {
    const index = new PolicyReportIndex();
    const many = Array.from({ length: 6 }, (_, i) =>
      report(
        "PolicyReport",
        `big${i}`,
        Array.from({ length: 9_000 }, (_, j) => ({
          policy: `p${j}`,
          result: "fail",
          severity: i === 5 ? "critical" : "low",
        })),
      ),
    );

    index.update(many);

    const { findings, total } = index.findings();

    expect(total).toBe(54_000);
    expect(findings).toHaveLength(maxKeptFindings);
    expect(findings.filter((finding) => finding.severity === "critical")).toHaveLength(9_000);

    const outcome = runChecksDetailed(inputsOf({ "wgpolicyk8s.io/PolicyReport": many }), policyReportChecks);

    expect(outcome.stats.get("policy-report-violations")?.stopped).toContain("54,000");
  });
});
