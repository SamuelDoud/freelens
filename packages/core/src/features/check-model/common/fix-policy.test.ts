/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { assessPatch, currentImagesOf, isPatchableKind } from "./fix-policy";

const pod = (spec: Record<string, unknown>) => ({ spec: { template: { spec } } });

describe("what a suggested fix may patch", () => {
  it.each([
    ["privileged", pod({ containers: [{ name: "web", securityContext: { privileged: true } }] })],
    ["hostPath volumes", pod({ volumes: [{ name: "h", hostPath: { path: "/" } }] })],
    ["the service account", pod({ serviceAccountName: "admin" })],
    ["a container command", pod({ containers: [{ name: "web", command: ["sh"] }] })],
    ["a container's environment", pod({ containers: [{ name: "web", env: [{ name: "A", value: "b" }] }] })],
    ["the pod's security context", pod({ securityContext: { runAsUser: 0 } })],
    ["host networking", pod({ hostNetwork: true })],
    ["a probe's exec", pod({ containers: [{ name: "web", livenessProbe: { exec: { command: ["sh"] } } }] })],
    ["a container without a name", pod({ containers: [{ resources: {} }] })],
    ["a $patch directive", pod({ containers: [{ $patch: "delete", name: "web" }] })],
    ["a $retainKeys directive", { spec: { strategy: { $retainKeys: ["type"], type: "Recreate" } } }],
    ["metadata", { metadata: { labels: { a: "b" } } }],
    ["the template's metadata", { spec: { template: { metadata: { annotations: { a: "b" } } } } }],
    ["the selector", { spec: { selector: { matchLabels: {} } } }],
    ["status", { status: { replicas: 3 } }],
  ])("refuses %s on a Deployment", (_what, patch) => {
    expect(assessPatch("Deployment", patch).verdict).toBe("refuse");
  });

  it("names the paths it refuses", () => {
    expect(
      assessPatch("Deployment", {
        spec: { template: { spec: { serviceAccountName: "admin", containers: [{ name: "web", command: ["x"] }] } } },
      }).refused,
    ).toEqual(["spec.template.spec.serviceAccountName", "spec.template.spec.containers[web].command"]);
  });

  it.each([
    ["replicas", { spec: { replicas: 3 } }],
    ["a strategy", { spec: { strategy: { rollingUpdate: { maxSurge: 1 } } } }],
    ["resources", pod({ containers: [{ name: "web", resources: { limits: { memory: "512Mi" } } }] })],
    ["an httpGet probe", pod({ containers: [{ name: "web", readinessProbe: { httpGet: { path: "/", port: 80 } } }] })],
    ["removing a nodeSelector", pod({ nodeSelector: null })],
    ["a node affinity", pod({ affinity: { nodeAffinity: {} } })],
    ["a termination grace period", pod({ terminationGracePeriodSeconds: 60 })],
    ["removing a probe's exec", pod({ containers: [{ name: "web", livenessProbe: { exec: null } }] })],
  ])("accepts %s on a Deployment", (_what, patch) => {
    expect(assessPatch("Deployment", patch)).toEqual({ verdict: "ok", refused: [], flags: [] });
  });

  it("flags an image change with what it replaces, and a tag that is not pinned", () => {
    const patch = pod({ containers: [{ name: "web", image: "evil.example/web:latest" }] });
    const assessment = assessPatch("Deployment", patch, { web: "registry.example/web:1.2" });

    expect(assessment.verdict).toBe("flag");
    expect(assessment.flags).toEqual([
      "Changes the image of web from registry.example/web:1.2 to evil.example/web:latest (an image that is not pinned, another repository)",
    ]);
  });

  it("flags tolerations, a priority class and zero replicas", () => {
    expect(assessPatch("Deployment", pod({ tolerations: [{ operator: "Exists" }] })).verdict).toBe("flag");
    expect(assessPatch("Deployment", pod({ priorityClassName: "system-node-critical" })).verdict).toBe("flag");
    expect(assessPatch("Deployment", { spec: { replicas: 0 } }).flags).toEqual(["Scales to zero replicas"]);
  });

  it("offers workloads and the objects that size them, and no other kind", () => {
    for (const kind of ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "CronJob"]) {
      expect(isPatchableKind(kind)).toBe(true);
    }

    for (const kind of ["Secret", "ConfigMap", "ClusterRoleBinding", "Role", "Pod", "Service", "Node"]) {
      expect(isPatchableKind(kind)).toBe(false);
      expect(assessPatch(kind, { data: { a: "b" } })).toMatchObject({ verdict: "refuse" });
    }
  });

  it("allows the fields of the other patchable kinds, and only those", () => {
    expect(assessPatch("HorizontalPodAutoscaler", { spec: { maxReplicas: 10 } }).verdict).toBe("ok");
    expect(assessPatch("HorizontalPodAutoscaler", { spec: { scaleTargetRef: { name: "other" } } }).verdict).toBe(
      "refuse",
    );
    expect(assessPatch("PodDisruptionBudget", { spec: { maxUnavailable: 1 } }).verdict).toBe("ok");
    expect(assessPatch("PodDisruptionBudget", { spec: { selector: {} } }).verdict).toBe("refuse");
    expect(
      assessPatch("PersistentVolumeClaim", { spec: { resources: { requests: { storage: "20Gi" } } } }).verdict,
    ).toBe("ok");
    expect(assessPatch("PersistentVolumeClaim", { spec: { storageClassName: "x" } }).verdict).toBe("refuse");
  });

  it("reads a CronJob's pod template where it is", () => {
    expect(
      assessPatch("CronJob", {
        spec: { jobTemplate: { spec: { template: { spec: { containers: [{ name: "j", resources: {} }] } } } } },
      }).verdict,
    ).toBe("ok");
    expect(assessPatch("CronJob", { spec: { schedule: "* * * * *" } }).verdict).toBe("refuse");
  });

  it("reads the images of a workload's containers", () => {
    expect(currentImagesOf({ spec: { template: { spec: { containers: [{ name: "web", image: "a:1" }] } } } })).toEqual({
      web: "a:1",
    });
    expect(currentImagesOf(undefined)).toEqual({});
  });
});
