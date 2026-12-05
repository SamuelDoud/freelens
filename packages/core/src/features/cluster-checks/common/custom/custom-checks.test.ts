/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecksDetailed } from "../all-checks";
import { compileExpression, parseQuantity } from "./cel";
import { customCheckDefinition } from "./custom-check-definition";
import {
  formatCustomCheck,
  localTextLimitBytes,
  maxChecksPerSource,
  parseCustomChecks,
  sharedTextLimitBytes,
} from "./parse-custom-checks";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "../finding";
import type { ResourceRef } from "./custom-check";
import type { CheckBudget } from "./custom-check-definition";

const now = Date.parse("2026-12-02T12:00:00Z");

const object = (kind: string, name: string, fields: Record<string, unknown> = {}, namespace = "default") =>
  ({
    kind,
    apiVersion: kind === "Deployment" ? "apps/v1" : "v1",
    metadata: {
      name,
      namespace,
      uid: `${kind}-${name}`,
      creationTimestamp: "2026-12-01T00:00:00Z",
      ...(fields.metadata as object),
    },
    selfLink: `/x/${kind}/${name}`,
    ...fields,
  }) as unknown as KubeObject;

const inputs = (objects: KubeObject[]): CheckInputs =>
  ({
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
    objectsOf: (ref: ResourceRef) => objects.filter((each) => each.kind === ref.kind),
    now,
  }) as CheckInputs;

const check = (spec: string, name = "my-check") =>
  `apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: ${name}
spec:
  title: My check
  severity: warning
  remedy: Do the right thing to the object.
${spec}`;

const run = (yamlText: string, objects: KubeObject[], budget?: Partial<CheckBudget>) => {
  const parsed = parseCustomChecks(yamlText);

  expect(parsed.problems).toEqual([]);

  const result = runChecksDetailed(
    inputs(objects),
    parsed.checks.map((spec) => customCheckDefinition(spec, { type: "local", file: "mine.yaml" }, budget)),
  );

  return {
    found: result.findings.map((finding) => `${finding.checkId} ${finding.name}: ${finding.message}`),
    stats: [...result.stats.values()],
  };
};

const latestDeployment = (name: string, image: string) =>
  object("Deployment", name, { spec: { replicas: 2, template: { spec: { containers: [{ name: "app", image }] } } } });

describe("checks of the user", () => {
  it("find the objects for which problem is true, with message or messageExpression", () => {
    const text = check(`  resources: [Deployment]
  problem: object.spec.template.spec.containers.exists(c, c.image.endsWith(":latest"))
  messageExpression: '"Image " + object.spec.template.spec.containers[0].image'`);

    expect(run(text, [latestDeployment("web", "nginx:latest"), latestDeployment("api", "api:1.2")]).found).toEqual([
      "local/my-check web: Image nginx:latest",
    ]);
  });

  it("give one finding per message of problems, and skip what match leaves out", () => {
    const text = check(`  resources:
    - kind: Pod
  match: object.metadata.namespace != "kube-system"
  problems: object.spec.containers.filter(c, !has(c.resources.limits)).map(c, "Container " + c.name + " has no limits")`);
    const pod = (name: string, namespace: string) =>
      object(
        "Pod",
        name,
        {
          spec: {
            containers: [
              { name: "a", resources: {} },
              { name: "b", resources: { limits: { cpu: "1" } } },
              { name: "c", resources: {} },
            ],
          },
        },
        namespace,
      );

    expect(run(text, [pod("p", "default"), pod("dns", "kube-system")]).found).toEqual([
      "local/my-check p: Container a has no limits",
      "local/my-check p: Container c has no limits",
    ]);
  });

  it("give related objects of the same namespace only", () => {
    const text = check(`  resources: [ConfigMap]
  related: [Pod]
  problem: >-
    !related.Pod.exists(p, p.spec.volumes.exists(v, has(v.configMap) && v.configMap.name == object.metadata.name))
  message: No pod mounts it`);
    const mounting = (namespace: string) =>
      object(
        "Pod",
        `user-${namespace}`,
        { spec: { volumes: [{ name: "v", configMap: { name: "settings" } }] } },
        namespace,
      );

    expect(
      run(text, [
        object("ConfigMap", "settings", {}, "default"),
        object("ConfigMap", "settings", {}, "lonely"),
        mounting("default"),
        mounting("elsewhere"),
      ]).found,
    ).toEqual(["local/my-check settings: No pod mounts it"]);
  });

  it("report an object it cannot evaluate as an error of the check, not a finding", () => {
    const text = check(`  resources: [Deployment]
  problem: object.spec.paused`);
    const { found, stats } = run(text, [latestDeployment("web", "x:1")]);

    expect(found).toEqual([]);
    expect(stats[0].errorCount).toBe(1);
    expect(stats[0].errors[0]).toMatch(/^Deployment default\/web: .*paused/);
  });

  it("report a problem that is not a boolean", () => {
    const { stats } = run(check(`  resources: [Deployment]\n  problem: object.spec.replicas`), [
      latestDeployment("web", "x:1"),
    ]);

    expect(stats[0].errors).toEqual(["Deployment default/web: problem gave a number, not true or false"]);
  });

  it("know quantities and time", () => {
    const text = check(`  resources: [Pod]
  problem: >-
    object.spec.containers.exists(c, quantity(c.resources.requests.memory) > quantity("1Gi"))
    && now - timestamp(object.metadata.creationTimestamp) > duration("1h")`);
    const pod = (name: string, memory: string) =>
      object("Pod", name, { spec: { containers: [{ name: "a", resources: { requests: { memory } } }] } });

    expect(run(text, [pod("big", "2Gi"), pod("small", "512Mi")]).found).toEqual(["local/my-check big: My check"]);
    expect(parseQuantity("250m")).toBe(0.25);
    expect(parseQuantity("1.5Gi")).toBe(1.5 * 2 ** 30);
    expect(() => parseQuantity("lots")).toThrow(/Not a quantity/);
  });

  it("read optional fields with .? and orValue", () => {
    const text = check(`  resources: [Deployment]
  problem: object.spec.?paused.orValue(false)`);

    expect(
      run(text, [object("Deployment", "a", { spec: { paused: true } }), object("Deployment", "b", { spec: {} })]).found,
    ).toEqual(["local/my-check a: My check"]);
  });
});

describe("the budget of a check of the user", () => {
  const pods = (count: number) => Array.from({ length: count }, (_, index) => object("Pod", `pod-${index}`));
  // Every pod is compared with every pod: 3,000 x 3,000 reads
  const quadratic = check(`  resources: [Pod]
  related: [Pod]
  problem: related.Pod.exists(p, p.metadata.name == object.metadata.name + "-x")`);
  const linear = check(`  resources: [Namespace]
  related: [Pod]
  problem: related.Pod.exists(p, p.metadata.name == "absent")`);

  it("stops a check that reads more than its budget, and says so", () => {
    const { stats } = run(quadratic, pods(3000), { reads: 100_000 });

    expect(stats[0].stopped).toMatch(/read more than 100000 related objects/);
    expect(stats[0].ms).toBeLessThan(2000);
  });

  it("stops a check that runs longer than its time budget", () => {
    let clock = 0;
    const { stats } = run(quadratic, pods(3000), { reads: Number.MAX_SAFE_INTEGER, ms: 500, now: () => (clock += 1) });

    expect(stats[0].stopped).toMatch(/500 ms/);
  });

  it("runs a linear check over the same objects to the end", () => {
    const { found, stats } = run(linear, [object("Namespace", "default"), ...pods(3000)], { reads: 100_000 });

    expect(stats[0].stopped).toBeUndefined();
    expect(stats[0].errorCount).toBe(0);
    expect(found).toEqual([]);
  });

  it("does not let exists() absorb a budget that ran out inside it", () => {
    // Without the budget this check finds the namespace
    const absent = check(`  resources: [Namespace]
  related: [Pod]
  problem: '!related.Pod.exists(p, p.metadata.name == "absent")'`);
    const objects = [object("Namespace", "default"), ...pods(3000)];

    expect(run(absent, objects).found).toEqual(["local/my-check default: My check"]);

    const { found, stats } = run(absent, objects, { reads: 100 });

    expect(found).toEqual([]);
    expect(stats[0].stopped).toBeDefined();
  });

  it("stops a quadratic check over a cel.bind list, which reads each related object once", () => {
    const bound = check(`  resources: [Namespace]
  related: [Pod]
  problem: 'cel.bind(names, related.Pod.map(p, p.metadata.name), names.exists(a, names.exists(b, a == b + "x")))'`);
    const { stats } = run(bound, [object("Namespace", "default"), ...pods(1500)], { steps: 100_000 });

    expect(stats[0].stopped).toMatch(/loop iterations/);
    expect(stats[0].ms).toBeLessThan(2000);
  });

  it("stops nested comprehensions over list literals", () => {
    const literal = `[${Array.from({ length: 100 }, (_, index) => index).join(", ")}]`;
    const nested = check(`  resources: [Namespace]
  problem: '${literal}.exists(a, ${literal}.exists(b, ${literal}.exists(c, ${literal}.exists(d, a + b + c + d < 0))))'`);
    const { stats } = run(nested, [object("Namespace", "default")], { steps: 100_000 });

    expect(stats[0].stopped).toMatch(/loop iterations/);
  });

  it("refuses a list literal of 101 elements", () => {
    const parsed = parseCustomChecks(
      check(`  resources: [Namespace]
  problem: '[${Array.from({ length: 101 }, (_, index) => index).join(", ")}].size() > 0'`),
    );

    expect(parsed.checks).toEqual([]);
    expect(parsed.problems.join("\n")).toMatch(/maxListElements|list/i);
  });

  it("does not leave the loop meter behind for expressions evaluated elsewhere", () => {
    run(linear, [object("Namespace", "default"), ...pods(10)]);

    expect(compileExpression("[1, 2, 3].exists(a, a == 2)")({})).toBe(true);
  });

  it("keeps the findings of the objects it evaluated before it stopped", () => {
    const early = check(`  resources: [Pod]
  related: [Pod]
  problem: related.Pod.exists(p, p.metadata.name == object.metadata.name)`);
    const { found, stats } = run(early, pods(1000), { reads: 50_000 });

    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(1000);
    expect(stats[0].stopped).toBeDefined();
  });
});

describe("the size of the text of checks", () => {
  const minimal = (name: string) => `apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: ${name}
spec:
  title: ${name}
  severity: warning
  remedy: Do the right thing to the object.
  resources: [Pod]
  problem: "true"
`;

  it("rejects a text with too many aliases", () => {
    const aliases = Array.from({ length: 60 }, () => "*a").join(", ");
    const parsed = parseCustomChecks(`${minimal("bomb")}---\nanchor: &a [1]\nalias: [${aliases}]\n`);

    expect(parsed.problems[0]).toMatch(/^Not valid YAML/);
  });

  it("refuses a shared text over the cap, before parsing it", () => {
    const text = `${minimal("big")}# ${"x".repeat(sharedTextLimitBytes)}\n`;

    expect(parseCustomChecks(text, { maxBytes: sharedTextLimitBytes }).problems).toEqual([
      expect.stringMatching(/too large/),
    ]);
    expect(parseCustomChecks(text).problems).toEqual([]);
    expect(localTextLimitBytes).toBeGreaterThan(sharedTextLimitBytes);
  });

  it("refuses a text with more checks than a source may have", () => {
    const text = Array.from({ length: maxChecksPerSource + 1 }, (_, index) => minimal(`check-${index}`)).join("---\n");
    const parsed = parseCustomChecks(text);

    expect(parsed.checks).toEqual([]);
    expect(parsed.problems).toEqual([expect.stringMatching(/at most 50 checks/)]);
  });
});

describe("parsing checks", () => {
  it("reads several documents and a List", () => {
    const text = `${check("  resources: [Pod]\n  problem: 'false'", "one")}\n---\napiVersion: v1\nkind: List\nitems:\n  - apiVersion: freelens.app/v1alpha1\n    kind: Check\n    metadata: {name: two}\n    spec: {title: T, severity: info, remedy: Some remedy text., resources: [Pod], problem: "true"}\n`;
    const parsed = parseCustomChecks(text);

    expect(parsed.problems).toEqual([]);
    expect(parsed.checks.map((each) => each.name)).toEqual(["one", "two"]);
  });

  it("says everything that is wrong, field by field", () => {
    const parsed = parseCustomChecks(`apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: Bad_Name
---
apiVersion: freelens.app/v1alpha1
kind: Check
metadata:
  name: broken
spec:
  title: ""
  severity: high
  remedy: Fix it, please.
  resources: [deployment]
  condition: "true"
  problem: object.spec.replicas ==
`);

    expect(parsed.checks).toEqual([]);
    expect(parsed.problems).toEqual([
      'document 1: metadata.name must be lowercase letters, digits and "-", such as no-latest-images',
      "check broken: spec has unknown fields: condition; the fields are title, severity, remedy, resources, related, match, problem, problems, message, messageExpression",
      "check broken: spec.title must be a non-empty string",
      "check broken: spec.severity must be one of critical, warning, info",
      "check broken: spec.resources[0] must be a kind in PascalCase, such as Deployment",
      "check broken: spec.resources must name at least one kind",
      expect.stringMatching(/^check broken: spec.problem is not valid CEL: .*\n.*object.spec.replicas ==\n\s+\^/),
    ]);
  });

  it("wants exactly one of problem and problems", () => {
    expect(parseCustomChecks(check("  resources: [Pod]")).problems).toEqual([
      expect.stringContaining("spec needs exactly one of problem"),
    ]);
  });

  it("refuses YAML that is not YAML, and a text without a check", () => {
    expect(parseCustomChecks("a: [").problems[0]).toMatch(/^Not valid YAML/);
    expect(parseCustomChecks("").problems).toEqual(["No check in the text"]);
  });

  it("writes a check as YAML that reads back the same", () => {
    const [spec] = parseCustomChecks(
      check(
        `  resources: [Pod, {kind: Certificate, apiVersion: cert-manager.io/v1}]\n  problem: "true"\n  message: Hi`,
      ),
    ).checks;

    expect(parseCustomChecks(formatCustomCheck(spec)).checks).toEqual([spec]);
  });
});
