/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecksDetailed } from "../all-checks";
import { parseQuantity } from "./cel";
import { customCheckDefinition } from "./custom-check-definition";
import { formatCustomCheck, parseCustomChecks } from "./parse-custom-checks";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckInputs } from "../finding";
import type { ResourceRef } from "./custom-check";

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

const run = (yamlText: string, objects: KubeObject[]) => {
  const parsed = parseCustomChecks(yamlText);

  expect(parsed.problems).toEqual([]);

  const result = runChecksDetailed(
    inputs(objects),
    parsed.checks.map((spec) => customCheckDefinition(spec, { type: "local", file: "mine.yaml" })),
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
