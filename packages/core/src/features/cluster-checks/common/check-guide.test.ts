/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { runChecksDetailed } from "./all-checks";
import { checkAuthoringGuide } from "./check-guide";
import { customCheckDefinition } from "./custom/custom-check-definition";
import { parseCustomChecks } from "./custom/parse-custom-checks";

import type { KubeObject } from "@freelensapp/kube-object";

import type { ResourceRef } from "./custom/custom-check";
import type { CheckInputs } from "./finding";

const yamlBlocks = [...checkAuthoringGuide.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => match[1]);

const object = (kind: string, name: string, { metadata, ...fields }: Record<string, unknown>, namespace?: string) =>
  ({
    kind,
    metadata: { name, namespace, uid: `${kind}-${name}`, ...(metadata as object) },
    selfLink: `/x/${kind}/${name}`,
    ...fields,
  }) as unknown as KubeObject;

const run = (text: string, objects: KubeObject[]) => {
  const parsed = parseCustomChecks(text);

  expect(parsed.problems).toEqual([]);

  const result = runChecksDetailed(
    {
      objectsOf: (ref: ResourceRef) => objects.filter((each) => each.kind === ref.kind),
      now: Date.parse("2026-12-02T12:00:00Z"),
    } as unknown as CheckInputs,
    parsed.checks.map((spec) => customCheckDefinition(spec, { type: "local", file: "guide.yaml" })),
  );

  expect([...result.stats.values()].flatMap((stats) => stats.errors)).toEqual([]);

  return result.findings.map((finding) => `${finding.name}: ${finding.message}`);
};

describe("the guide to writing checks", () => {
  it("has its front matter stripped", () => {
    expect(checkAuthoringGuide.startsWith("# Write a Freelens check")).toBe(true);
  });

  it("gives only valid checks as examples", () => {
    expect(yamlBlocks.length).toBe(5);

    for (const block of yamlBlocks) {
      expect(parseCustomChecks(block).problems).toEqual([]);
    }
  });

  it("gives examples that find what they say", () => {
    const [unpinned, probes, team, unused, certificate] = yamlBlocks;
    const deployment = (name: string, image: string) =>
      object("Deployment", name, { spec: { template: { spec: { containers: [{ name: "app", image }] } } } }, "web");

    expect(run(unpinned, [deployment("a", "nginx"), deployment("b", "nginx:1.27")])).toEqual(["a: Unpinned: app"]);

    const pod = (name: string, namespace: string, phase: string) =>
      object(
        "Pod",
        name,
        { spec: { containers: [{ name: "app" }, { name: "probed", readinessProbe: {} }] }, status: { phase } },
        namespace,
      );

    expect(
      run(probes, [pod("a", "web", "Running"), pod("b", "kube-system", "Running"), pod("c", "web", "Pending")]),
    ).toEqual(["a: Container app has no readiness probe"]);

    expect(
      run(team, [
        object("Namespace", "web", { metadata: { labels: { team: "x" } } }),
        object("Namespace", "api", {}),
        object("Namespace", "kube-system", {}),
      ]),
    ).toEqual(["api: No team label"]);

    expect(
      run(unused, [
        object("ConfigMap", "used", {}, "web"),
        object("ConfigMap", "by-env", {}, "web"),
        object("ConfigMap", "unused", {}, "web"),
        object("ConfigMap", "kube-root-ca.crt", {}, "web"),
        object(
          "Pod",
          "p",
          {
            spec: {
              volumes: [
                { name: "v", configMap: { name: "used" } },
                { name: "e", emptyDir: {} },
              ],
              containers: [
                {
                  name: "c",
                  env: [
                    { name: "X", valueFrom: { configMapKeyRef: { name: "by-env", key: "k" } } },
                    { name: "Y", value: "1" },
                  ],
                },
              ],
            },
          },
          "web",
        ),
      ]),
    ).toEqual(["unused: No pod mounts or reads it"]);

    expect(
      run(certificate, [
        object("Certificate", "ok", { status: { conditions: [{ type: "Ready", status: "True" }] } }, "web"),
        object(
          "Certificate",
          "bad",
          { status: { conditions: [{ type: "Ready", status: "False", message: "Issuer not found" }] } },
          "web",
        ),
        object("Certificate", "new", {}, "web"),
      ]),
    ).toEqual(["bad: Issuer not found"]);
  });
});
