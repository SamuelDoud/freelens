/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { raw } from "../checks/shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckSeverity, Finding } from "../finding";

/** Each report API group names its kinds differently; the group alone tells which cluster serves what. */
export const policyReportRefs = [
  { apiVersion: "wgpolicyk8s.io/v1alpha2", kind: "PolicyReport" },
  { apiVersion: "wgpolicyk8s.io/v1alpha2", kind: "ClusterPolicyReport" },
  { apiVersion: "openreports.io/v1alpha1", kind: "Report" },
  { apiVersion: "openreports.io/v1alpha1", kind: "ClusterReport" },
];

/** Kyverno's policies, read once for the description of each, which the results do not carry. */
export const clusterPolicyRef = { apiVersion: "kyverno.io/v1", kind: "ClusterPolicy" };

export const policyDescriptionAnnotation = "policies.kyverno.io/description";

/** What the page keeps of a cluster at most: a cluster with more results shows the most severe and says how many are left out. */
export const maxKeptFindings = 50_000;

const messageLength = 400;
const descriptionLength = 600;
const internedMessagesMax = 20_000;

/** One result that is not a pass or a skip, reduced to what a person decides on. */
interface KeptResult {
  readonly policy: string;
  readonly rule: string;
  readonly result: "fail" | "warn" | "error";
  readonly severity: string;
  readonly message: string;
  readonly category: string;
}

interface Scope {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly uid: string;
}

interface Entry {
  readonly resourceVersion: string | undefined;
  readonly scope: Scope;
  readonly kept: readonly KeptResult[];
  readonly passed: number;
  readonly skipped: number;
}

/** The severity of a finding for a result, as the plan maps them: fail by the policy's severity, warn a warning, error a warning about the policy. */
export const severityOfResult = (result: KeptResult["result"], severity: string): CheckSeverity => {
  if (result !== "fail") {
    return "warning";
  }

  switch (severity) {
    case "critical":
    case "high":
      return "critical";
    case "low":
    case "info":
      return "info";
    default:
      return "warning";
  }
};

/** The plural of a kind as a path segment, for the link to the object a report is about; a guess for kinds that pluralize irregularly. */
const resourceOf = (kind: string): string => {
  const lower = kind.toLowerCase();

  if (/(s|x|ch|sh)$/.test(lower)) return `${lower}es`;
  if (/[^aeiou]y$/.test(lower)) return `${lower.slice(0, -1)}ies`;

  return `${lower}s`;
};

const selfLinkOf = ({ apiVersion, kind, name, namespace }: Scope): string => {
  const root = apiVersion.includes("/") ? `/apis/${apiVersion}` : `/api/${apiVersion}`;

  return `${root}${namespace ? `/namespaces/${namespace}` : ""}/${resourceOf(kind)}/${name}`;
};

/**
 * Policy results by report, kept between runs. A report is read once and again only when its
 * resourceVersion changes, so the work follows the reports that change and the memory follows the
 * results that fail, not the ones that pass, which are most of them and are only counted.
 */
export class PolicyReportIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly interned = new Map<string, string>();
  private readonly descriptions = new Map<string, string>();
  private cached: { findings: Finding[]; total: number } | undefined;
  /** How many reports were read: for tests and measurements. */
  reportsRead = 0;

  private intern(text: string): string {
    const known = this.interned.get(text);

    if (known !== undefined) {
      return known;
    }

    // Bounded: a cluster whose messages are all different must not keep them all.
    if (this.interned.size >= internedMessagesMax) {
      this.interned.clear();
    }

    this.interned.set(text, text);

    return text;
  }

  private read(report: KubeObject): Entry {
    const body = raw(report) as any;
    const owner = report.metadata.ownerReferences?.[0];
    const given = body.scope ?? {};
    const kind: string = given.kind ?? owner?.kind ?? report.kind;
    const name: string = given.name ?? owner?.name ?? report.metadata.name;
    const namespace: string | undefined =
      given.namespace ?? (given.kind || owner ? report.metadata.namespace : undefined);
    const apiVersion: string = given.apiVersion ?? owner?.apiVersion ?? "v1";
    const uid: string =
      given.uid ??
      (owner && owner.kind === kind && owner.name === name ? owner.uid : undefined) ??
      `${kind}/${namespace ?? ""}/${name}`;
    const kept: KeptResult[] = [];
    let passed = 0;
    let skipped = 0;

    for (const result of body.results ?? []) {
      const outcome = result.result;

      if (outcome === "pass") {
        passed++;
      } else if (outcome === "skip") {
        skipped++;
      } else if (outcome === "fail" || outcome === "warn" || outcome === "error") {
        kept.push({
          policy: this.intern(String(result.policy ?? "")),
          rule: this.intern(String(result.rule ?? "")),
          result: outcome,
          severity: this.intern(String(result.severity ?? "")),
          message: this.intern(String(result.message ?? "").slice(0, messageLength)),
          category: this.intern(String(result.category ?? "")),
        });
      }
    }

    return {
      resourceVersion: report.metadata.resourceVersion,
      scope: { apiVersion, kind, name, namespace, uid },
      kept,
      passed,
      skipped,
    };
  }

  /** Brings the index up to date with the reports of the cluster. */
  update(reports: readonly KubeObject[]): void {
    const present = new Set<string>();
    let changed = false;

    for (const report of reports) {
      const key = report.metadata.uid ?? report.selfLink;

      present.add(key);

      if (!this.entries.has(key) || this.entries.get(key)?.resourceVersion !== report.metadata.resourceVersion) {
        this.entries.set(key, this.read(report));
        this.reportsRead++;
        changed = true;
      }
    }

    for (const key of this.entries.keys()) {
      if (!present.has(key)) {
        this.entries.delete(key);
        changed = true;
      }
    }

    if (changed) {
      this.cached = undefined;
    }
  }

  /** The descriptions of the policies, by policy name. A change of them makes the findings again. */
  updatePolicies(policies: readonly KubeObject[]): void {
    const next = new Map<string, string>();

    for (const policy of policies) {
      const description = policy.metadata.annotations?.[policyDescriptionAnnotation];

      if (description) {
        next.set(policy.metadata.name, description.slice(0, descriptionLength));
      }
    }

    const same =
      next.size === this.descriptions.size && [...next].every(([name, text]) => this.descriptions.get(name) === text);

    if (!same) {
      this.descriptions.clear();
      next.forEach((text, name) => this.descriptions.set(name, text));
      this.cached = undefined;
    }
  }

  /**
   * One finding per object, policy and rule, however many reports of the two API groups say it. The
   * most severe come first when the cluster has more than `maxKeptFindings`; `total` is how many there were.
   */
  findings(): { findings: Finding[]; total: number } {
    if (this.cached) {
      return this.cached;
    }

    const seen = new Set<string>();
    const all: Finding[] = [];

    for (const { scope, kept } of this.entries.values()) {
      for (const result of kept) {
        const key = `${scope.uid}\n${result.policy}\n${result.rule}`;

        if (seen.has(key)) {
          continue;
        }

        seen.add(key);

        const label =
          result.rule && result.rule !== result.policy ? `${result.policy} / ${result.rule}` : result.policy;
        const message =
          result.result === "error"
            ? `${label}: the policy failed to run${result.message ? `: ${result.message}` : ""}`
            : `${label}${result.message ? `: ${result.message}` : ""}`;
        const description = this.descriptions.get(result.policy);

        all.push({
          checkId: policyReportsCheckId,
          severity: severityOfResult(result.result, result.severity),
          kind: scope.kind,
          name: scope.name,
          namespace: scope.namespace,
          uid: scope.uid,
          selfLink: selfLinkOf(scope),
          message,
          evidence: `${result.policy}/${result.rule}`,
          detail: [
            `Policy ${result.policy}, rule ${result.rule}: ${result.result}${result.severity ? `, severity ${result.severity}` : ""}${result.category ? `, category ${result.category}` : ""}.`,
            description ? `The policy says: ${description}` : undefined,
          ]
            .filter(Boolean)
            .join(" "),
        });
      }
    }

    const total = all.length;

    if (total > maxKeptFindings) {
      const rank = (finding: Finding) => (finding.severity === "critical" ? 0 : finding.severity === "warning" ? 1 : 2);

      all.sort((left, right) => rank(left) - rank(right));
      all.length = maxKeptFindings;
    }

    this.cached = { findings: all, total };

    return this.cached;
  }

  /** What the reports counted without keeping it. */
  counts(): { reports: number; passed: number; skipped: number } {
    let passed = 0;
    let skipped = 0;

    for (const entry of this.entries.values()) {
      passed += entry.passed;
      skipped += entry.skipped;
    }

    return { reports: this.entries.size, passed, skipped };
  }

  get size(): number {
    return this.entries.size;
  }
}

export const policyReportsCheckId = "policy-report-violations";

/** The index of this window's cluster: one per cluster frame, kept as long as it runs. */
export const clusterPolicyReportIndex = new PolicyReportIndex();
