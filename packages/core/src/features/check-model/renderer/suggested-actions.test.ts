/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { groupThemes, TemplateMemo } from "../common/themes";
import { actionTargets, apiVersionOfPath, checkModelVia, maxActionTargets, planAction } from "./suggested-actions";

import type { ObjectLike } from "../../change-records/renderer/requests";
import type { Finding } from "../../cluster-checks/common/finding";

const now = Date.UTC(2026, 11, 4, 12);
const web: ObjectLike = {
  kind: "Deployment",
  apiVersion: "apps/v1",
  metadata: { name: "web", namespace: "t29-ai-a", uid: "d-1" },
  selfLink: "/apis/apps/v1/namespaces/t29-ai-a/deployments/web",
};
const lookup = {
  workload: (kind: string, namespace?: string, name?: string) =>
    name === "web" && namespace === "t29-ai-a" ? web : undefined,
};
const podFinding = (index: number): Finding => ({
  checkId: "crash-loop",
  severity: "critical",
  kind: "Pod",
  name: `web-7d9f8b6c5-${index}aaaa`,
  namespace: "t29-ai-a",
  uid: `p-${index}`,
  selfLink: `/api/v1/namespaces/t29-ai-a/pods/web-7d9f8b6c5-${index}aaaa`,
  message: "Container is crash looping",
  owner: { kind: "Deployment", name: "web" },
});
const deploymentFinding = (name: string): Finding => ({
  checkId: "single-replica",
  severity: "warning",
  kind: "Deployment",
  name,
  namespace: "t29-ai-a",
  uid: `d-${name}`,
  selfLink: `/apis/apps/v1/namespaces/t29-ai-a/deployments/${name}`,
  message: "Runs a single replica",
});
const via = checkModelVia("claude", "claude-haiku-5-5");

describe("suggested fixes as change requests", () => {
  it("scales the theme's workload, attributed to the check model and its model", () => {
    const memo = new TemplateMemo();
    const findings = [podFinding(1), podFinding(2)];
    const [theme] = groupThemes(findings, [], now, memo);
    const action = { type: "scale" as const, target: "workload" as const, replicas: 3, summary: "More replicas" };
    const { targets } = actionTargets(theme, action, findings, lookup, memo);
    const plan = planAction(action, targets, via, now);

    expect(plan.problems).toEqual([]);
    expect(plan.requests).toEqual([
      expect.objectContaining({
        action: "scale",
        target: expect.objectContaining({ kind: "Deployment", name: "web", namespace: "t29-ai-a" }),
        summary: "Scale Deployment t29-ai-a/web to 3 replicas (suggested fix)",
        via: {
          kind: "agent",
          agent: "Freelens check model",
          provider: "claude",
          model: "claude-haiku-5-5",
          tool: "suggested-fix",
        },
        writes: [
          expect.objectContaining({ method: "PATCH", path: "/apis/apps/v1/namespaces/t29-ai-a/deployments/web/scale" }),
        ],
      }),
    ]);
  });

  it("patches each object of a theme of workloads, one request per object, still found in the findings", () => {
    const memo = new TemplateMemo();
    const findings = [deploymentFinding("a"), deploymentFinding("b"), deploymentFinding("c")];
    const [theme] = groupThemes(findings, [], now, memo);
    const action = {
      type: "patch" as const,
      target: "objects" as const,
      patch: { spec: { replicas: 2 } },
      summary: "Two replicas",
    };
    const { targets } = actionTargets(theme, action, findings.slice(0, 2), lookup, memo);
    const plan = planAction(action, targets, via, now);

    expect(plan.requests.map((request) => [request.target.name, request.writes[0]])).toEqual([
      [
        "a",
        {
          method: "PATCH",
          path: "/apis/apps/v1/namespaces/t29-ai-a/deployments/a",
          patchType: "strategic",
          body: { spec: { replicas: 2 } },
        },
      ],
      [
        "b",
        {
          method: "PATCH",
          path: "/apis/apps/v1/namespaces/t29-ai-a/deployments/b",
          patchType: "strategic",
          body: { spec: { replicas: 2 } },
        },
      ],
    ]);
  });

  it("deletes Pods only, restarts and scales only the kinds that can be, and changes at most fifty objects", () => {
    const deletePlan = planAction(
      { type: "delete", target: "objects", summary: "Recreate" },
      [
        web,
        {
          ...web,
          kind: "Pod",
          apiVersion: "v1",
          metadata: { name: "p", namespace: "a" },
          selfLink: "/api/v1/namespaces/a/pods/p",
        },
      ],
      via,
      now,
    );

    expect(deletePlan.requests.map((request) => request.writes[0].method)).toEqual(["DELETE"]);
    expect(deletePlan.problems).toEqual(["Deployment t29-ai-a/web is not a Pod: a suggested fix deletes Pods only."]);

    const many = Array.from({ length: 60 }, (_, index) => ({
      ...web,
      metadata: { ...web.metadata, name: `w${index}` },
      selfLink: `/apis/apps/v1/namespaces/a/deployments/w${index}`,
    }));
    const restart = planAction({ type: "restart", target: "workload", summary: "Restart" }, many, via, now);

    expect(restart.requests).toHaveLength(maxActionTargets);
    expect(restart.skipped).toBe(10);
  });

  describe("what a suggested patch may change", () => {
    const secret: ObjectLike = {
      kind: "Secret",
      apiVersion: "v1",
      metadata: { name: "db", namespace: "t29-ai-a", uid: "s-1" },
      selfLink: "/api/v1/namespaces/t29-ai-a/secrets/db",
    };

    it("does not patch a Secret of the theme", () => {
      const memo = new TemplateMemo();
      const finding: Finding = {
        ...deploymentFinding("db"),
        kind: "Secret",
        uid: "s-1",
        selfLink: secret.selfLink as string,
        checkId: "secret-unused",
      };
      const [theme] = groupThemes([finding], [], now, memo);
      const action = {
        type: "patch" as const,
        target: "objects" as const,
        patch: { data: { password: "eA==" } },
        summary: "Rotate",
      };
      const { targets } = actionTargets(theme, action, [finding], lookup, memo);
      const plan = planAction(action, targets, via, now);

      expect(targets).toEqual([]);
      expect(plan.requests).toEqual([]);
      expect(actionTargets(theme, action, [finding], lookup, memo).problems.join(" ")).toMatch(/Secret t29-ai-a\/db/);
      expect(planAction(action, [secret], via, now)).toMatchObject({ requests: [], problems: [expect.any(String)] });
    });

    it("refuses a patch that adds a privileged container, hostPath and a service account, with the paths", () => {
      const action = {
        type: "patch" as const,
        target: "workload" as const,
        patch: {
          spec: {
            template: {
              spec: {
                serviceAccountName: "admin",
                volumes: [{ name: "h", hostPath: { path: "/" } }],
                containers: [{ name: "web", securityContext: { privileged: true } }],
              },
            },
          },
        },
        summary: "Fix the crash",
      };
      const plan = planAction(action, [web], via, now);

      expect(plan.requests).toEqual([]);
      expect(plan.problems).toEqual([
        expect.stringContaining(
          "spec.template.spec.serviceAccountName, spec.template.spec.volumes, spec.template.spec.containers[web].securityContext",
        ),
      ]);
    });

    it("flags an image change, with the image it replaces", () => {
      const current = {
        ...web,
        spec: { template: { spec: { containers: [{ name: "web", image: "registry.example/web:1" }] } } },
      };
      const action = {
        type: "patch" as const,
        target: "workload" as const,
        patch: { spec: { template: { spec: { containers: [{ name: "web", image: "registry.example/web:2" }] } } } },
        summary: "Use the fixed image",
      };
      const plan = planAction(action, [current], via, now);

      expect(plan.requests).toHaveLength(1);
      expect(plan.flags).toEqual([
        "Changes the image of web from registry.example/web:1 to registry.example/web:2 (no digest)",
      ]);
    });
  });

  it("says why a fix has nothing to change", () => {
    const memo = new TemplateMemo();
    const [theme] = groupThemes([{ ...podFinding(1), owner: { kind: "Deployment", name: "gone" } }], [], now, memo);

    expect(
      actionTargets(theme, { type: "restart", target: "workload", summary: "s" }, [], lookup, memo).problems,
    ).toEqual(["The workload Deployment t29-ai-a/gone was not found."]);
  });

  it("reads the apiVersion from an object's path", () => {
    expect(apiVersionOfPath("/api/v1/namespaces/a/pods/p")).toBe("v1");
    expect(apiVersionOfPath("/apis/apps/v1/namespaces/a/deployments/d")).toBe("apps/v1");
    expect(apiVersionOfPath("nonsense")).toBeUndefined();
  });
});
