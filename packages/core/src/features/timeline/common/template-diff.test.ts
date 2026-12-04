/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { configReferencesOf, diffPodTemplates, imagesOf } from "./template-diff";

const template = (container: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  metadata: { labels: { app: "payments", "pod-template-hash": "abc" } },
  spec: { containers: [{ name: "api", image: "payments:v2.13", ...container }], ...extra },
});

describe("diffPodTemplates", () => {
  it("names the image that changed", () => {
    expect(diffPodTemplates(template({}), template({ image: "payments:v2.14" }))).toEqual([
      "image api: payments:v2.13 → payments:v2.14",
    ]);
  });

  it("ignores the labels the controller adds to each revision", () => {
    const after = template({});

    after.metadata.labels["pod-template-hash"] = "def";

    expect(diffPodTemplates(template({}), after)).toEqual([]);
  });

  it("shows env values, but a Secret's only by its name and key", () => {
    expect(
      diffPodTemplates(
        template({
          env: [
            { name: "LEVEL", value: "info" },
            { name: "OLD", value: "1" },
          ],
        }),
        template({
          env: [
            { name: "LEVEL", value: "debug" },
            { name: "PASSWORD", valueFrom: { secretKeyRef: { name: "db", key: "password" } } },
          ],
        }),
      ),
    ).toEqual(["env api LEVEL: info → debug", "env api OLD: − 1", "env api PASSWORD: + Secret db/password"]);
  });

  it("lists envFrom sources added and removed", () => {
    expect(
      diffPodTemplates(
        template({ envFrom: [{ configMapRef: { name: "old" } }] }),
        template({ envFrom: [{ secretRef: { name: "new" } }] }),
      ),
    ).toEqual(["envFrom api: + Secret new", "envFrom api: − ConfigMap old"]);
  });

  it("compares resources field by field", () => {
    expect(
      diffPodTemplates(
        template({ resources: { limits: { memory: "128Mi" }, requests: { cpu: "100m" } } }),
        template({ resources: { limits: { memory: "256Mi" }, requests: { cpu: "100m" } } }),
      ),
    ).toEqual(["resources api limits.memory: 128Mi → 256Mi"]);
  });

  it("shows command and args, a restart, containers added and removed, and other fields", () => {
    const before = template({ args: ["--port", "80"] }, { nodeSelector: { zone: "a" } });
    const after = {
      metadata: {
        labels: { app: "payments" },
        annotations: { "kubectl.kubernetes.io/restartedAt": "2026-12-04T10:00:00Z" },
      },
      spec: {
        containers: [
          { name: "api", image: "payments:v2.13", args: ["--port", "8080"] },
          { name: "sidecar", image: "envoy:1.30" },
        ],
        nodeSelector: { zone: "b" },
      },
    };

    expect(diffPodTemplates(before, after)).toEqual([
      "args api: --port 80 → --port 8080",
      "container sidecar: + envoy:1.30",
      "restart requested at 2026-12-04T10:00:00Z",
      "other fields of the pod template changed",
    ]);
    expect(diffPodTemplates(after, before)).toContain("container sidecar: removed");
  });
});

describe("imagesOf and configReferencesOf", () => {
  it("lists the images of a template", () => {
    expect(imagesOf(template({}))).toBe("api=payments:v2.13");
  });

  it("finds every ConfigMap and Secret a pod spec refers to, once", () => {
    expect(
      configReferencesOf({
        volumes: [
          { configMap: { name: "settings" } },
          { secret: { secretName: "tls" } },
          { projected: { sources: [{ configMap: { name: "ca" } }, { secret: { name: "token" } }] } },
        ],
        containers: [
          {
            envFrom: [{ configMapRef: { name: "settings" } }, { secretRef: { name: "env" } }],
            env: [{ valueFrom: { secretKeyRef: { name: "db", key: "password" } } }],
          },
        ],
        imagePullSecrets: [{ name: "registry" }],
      }),
    ).toEqual([
      { kind: "ConfigMap", name: "settings" },
      { kind: "Secret", name: "tls" },
      { kind: "ConfigMap", name: "ca" },
      { kind: "Secret", name: "token" },
      { kind: "Secret", name: "env" },
      { kind: "Secret", name: "db" },
      { kind: "Secret", name: "registry" },
    ]);
  });
});
