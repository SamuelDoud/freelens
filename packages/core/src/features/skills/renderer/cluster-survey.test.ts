/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { ClusterSurvey, maxSurveyItems } from "./cluster-survey";

import type { KubeApiResource } from "../../../common/rbac";

const resource = (kind: string, group: string, apiName: string): KubeApiResource => ({
  kind,
  group,
  version: "v1",
  apiName,
  namespaced: true,
});

/** An API whose lists page through `count` generated objects, and that counts the objects it sends. */
const fakeApi = (counts: Record<string, number>) => {
  const sent = { objects: 0, metadataOnly: 0, requests: 0 };
  const get = async (path: string, query: Record<string, string | number>, metadataOnly: boolean) => {
    sent.requests += 1;
    if (metadataOnly) sent.metadataOnly += 1;

    if (path === "/version") return { gitVersion: "v1.33.1" };

    const total = counts[path] ?? 0;
    const start = Number(query.continue ?? 0);
    const end = Math.min(total, start + Number(query.limit));
    const items = Array.from({ length: end - start }, (_, offset) => {
      const index = start + offset;
      const namespace = `team${index % 7}-ns${index % 50}`;

      if (path === "/api/v1/namespaces") {
        return { metadata: { name: namespace, labels: index % 2 ? { team: `team${index % 7}` } : {} } };
      }

      if (path.endsWith("/ingresses")) {
        return {
          metadata: { name: `web${index}`, namespace },
          spec: { ingressClassName: "nginx", rules: [{ host: `app${index}.apps.example.com` }] },
        };
      }

      return {
        metadata: {
          name: index === 0 ? "prometheus-server" : `app${index}`,
          namespace: index === 0 ? "monitoring" : namespace,
          labels: { "app.kubernetes.io/name": `app${index}`, "app.kubernetes.io/managed-by": "Helm" },
        },
      };
    });

    sent.objects += items.length;

    return { items, metadata: end < total ? { continue: String(end), remainingItemCount: total - end } : {} };
  };

  return { get, sent };
};

describe("ClusterSurvey", () => {
  it("summarises a cluster of 100,000 pods from bounded reads", async () => {
    const api = fakeApi({
      "/api/v1/nodes": 180,
      "/api/v1/pods": 100_000,
      "/api/v1/namespaces": 350,
      "/apis/apps/v1/deployments": 12_000,
      "/apis/apps/v1/statefulsets": 40,
      "/apis/networking.k8s.io/v1/ingresses": 30,
      "/api/v1/services": 9000,
    });
    const survey = new ClusterSurvey({
      get: api.get,
      knownResources: () => [
        resource("Ingress", "networking.k8s.io", "ingresses"),
        resource("Widget", "widgets.example.com", "widgets"),
      ],
      findings: async () => [
        { checkId: "crash-loop", title: "Containers crash", severity: "critical", namespace: "team1-ns1" },
        { checkId: "crash-loop", title: "Containers crash", severity: "critical", namespace: "team1-ns1" },
      ],
    });

    const text = await survey.run("kwok");

    expect(text).toContain("Kubernetes v1.33.1");
    expect(text).toContain("- Pods: about 100000");
    expect(text).toContain("- 350 namespaces");
    expect(text).toContain("team=team1");
    expect(text).toContain(`- Deployment: about 12000`);
    expect(text).toContain("app.kubernetes.io/name (5040)");
    expect(text).toContain("Managed by: Helm");
    expect(text).toContain("- Ingresses: 30; classes nginx 30");
    expect(text).toContain("Domains: example.com 30");
    expect(text).toContain("Prometheus: Deployment monitoring/prometheus-server");
    expect(text).toContain("widgets.example.com (1 kinds)");
    expect(text).toContain("Containers crash (critical): 2, most in team1-ns1 2");
    expect(text.length).toBeLessThan(10_000);
    // The pods are counted from one object; no kind is read beyond the cap.
    expect(api.sent.objects).toBeLessThanOrEqual(180 + 1 + 350 + maxSurveyItems + 40 + 30 + 1 + 1 + 1);
  });

  it("says which part it could not read and goes on", async () => {
    const survey = new ClusterSurvey({
      get: async (path) => {
        if (path === "/api/v1/namespaces") throw new Error("namespaces is forbidden");

        return path === "/version" ? {} : { items: [], metadata: {} };
      },
      knownResources: () => [],
      findings: async () => [],
    });

    const text = await survey.run("locked");

    expect(text).toContain("## Namespaces\n(not readable: namespaces is forbidden)");
    expect(text).toContain("## Storage");
    expect(text).toContain("The checks find nothing.");
  });
});
