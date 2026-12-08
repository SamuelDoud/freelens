/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { context, db, frontend, networkPolicy, pod, tcp, web } from "./__tests__/fixtures";
import { detectNetworkPlugin } from "./cni";
import { compilePolicies } from "./evaluate";
import { computeFlows, computeMatrix, groupPods, portsToAsk, workloadOf } from "./flows";
import { podEndpointOf } from "./pods";

import type { DaemonSetObject } from "./cni";

const policies = compilePolicies({
  networkPolicies: [
    networkPolicy("prod", "db", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }], ports: [{ port: 5432 }] }],
    }),
  ],
});

describe("flows", () => {
  it("names a pod's workload by its owner, a ReplicaSet by its Deployment", () => {
    expect(
      workloadOf({
        metadata: {
          name: "web-5d9c7b8f4-abcde",
          labels: { "pod-template-hash": "5d9c7b8f4" },
          ownerReferences: [{ kind: "ReplicaSet", name: "web-5d9c7b8f4" }],
        },
      }),
    ).toBe("web");
    expect(workloadOf({ metadata: { name: "db-0", ownerReferences: [{ kind: "StatefulSet", name: "db" }] } })).toBe(
      "db",
    );
    expect(workloadOf({ metadata: { name: "lonely" } })).toBe("lonely");
  });

  it("groups pods of one workload that answer alike", () => {
    const groups = groupPods([
      { endpoint: web, workload: "web" },
      { endpoint: { ...web, name: "web-2", ips: ["10.0.1.9"] }, workload: "web" },
      { endpoint: { ...web, name: "web-3", labels: { app: "web", track: "canary" } }, workload: "web" },
      { endpoint: db, workload: "db" },
    ]);

    expect(groups.map(({ id, members }) => [id, members.length])).toEqual([
      ["prod/web", 2],
      ["prod/web (2)", 1],
      ["prod/db", 1],
    ]);
  });

  it("asks about the declared ports, or the one given", () => {
    expect(portsToAsk(db, undefined)).toEqual([{ protocol: "TCP", port: 5432 }]);
    expect(portsToAsk(frontend, undefined)).toEqual([{ protocol: "TCP" }]);
    expect(portsToAsk(db, tcp(80))).toEqual([tcp(80)]);
  });

  it("draws the flows a policy restricts, and the open ones only on request", () => {
    const pods = [
      { endpoint: web, workload: "web" },
      { endpoint: db, workload: "db" },
      { endpoint: frontend, workload: "frontend" },
    ];
    const restricted = computeFlows(policies, pods, {}, context);

    expect(restricted.edges.map(({ id, ports }) => [id, ports])).toEqual([["prod/web->prod/db", ["TCP 5432"]]]);
    expect(restricted.groups.find(({ id }) => id === "prod/db")?.isolatedBy.ingress).toEqual(["NetworkPolicy prod/db"]);

    const everything = computeFlows(policies, pods, { unrestricted: true }, context);

    expect(everything.edges.map(({ id }) => id).sort()).toEqual([
      "prod/db->prod/frontend",
      "prod/db->prod/web",
      "prod/frontend->prod/web",
      "prod/web->prod/db",
      "prod/web->prod/frontend",
    ]);
  });

  it("fills the matrix row by row", () => {
    expect(computeMatrix(policies, [web, db], undefined, context)).toEqual({
      pods: ["prod/web", "prod/db"],
      cells: [
        ["all", "all"],
        ["all", "none"],
      ],
    });
  });

  it("answers a large namespace in bounded time", () => {
    const many = compilePolicies({
      networkPolicies: Array.from({ length: 300 }, (_, index) =>
        networkPolicy("big", `p${index}`, {
          podSelector: { matchLabels: { app: `app-${index % 100}` } },
          policyTypes: ["Ingress", "Egress"],
          ingress: [
            { from: [{ podSelector: { matchLabels: { app: `app-${(index + 1) % 100}` } } }], ports: [{ port: 8080 }] },
          ],
          egress: [{ to: [{ namespaceSelector: {}, podSelector: { matchLabels: { tier: "shared" } } }] }],
        }),
      ),
    });
    const pods = Array.from({ length: 100 }, (_, index) => ({
      endpoint: pod(
        "big",
        `app-${index}-0`,
        { app: `app-${index}`, tier: index % 10 ? "x" : "shared" },
        `10.1.0.${index}`,
        [{ name: "http", port: 8080, protocol: "TCP" as const }],
      ),
      workload: `app-${index}`,
    }));
    const started = performance.now();
    const graph = computeFlows(many, pods, {}, { namespaceLabels: () => ({}) });

    expect(graph.groups).toHaveLength(100);
    expect(graph.edges.length).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("pods", () => {
  it("reads labels, IPs, declared ports of containers and sidecars, and the host network", () => {
    expect(
      podEndpointOf({
        metadata: { name: "web-0", namespace: "prod", labels: { app: "web" } },
        spec: {
          hostNetwork: true,
          serviceAccountName: "web",
          containers: [
            {
              ports: [
                { name: "http", containerPort: 8080 },
                { containerPort: 53, protocol: "UDP" },
              ],
            },
          ],
          initContainers: [{ ports: [{ name: "metrics", containerPort: 9090, protocol: "TCP" }] }],
        },
        status: { podIP: "10.0.0.1", podIPs: [{ ip: "10.0.0.1" }, { ip: "fd00::1" }] },
      }),
    ).toEqual({
      type: "pod",
      namespace: "prod",
      name: "web-0",
      labels: { app: "web" },
      ips: ["10.0.0.1", "fd00::1"],
      ports: [
        { name: "http", port: 8080, protocol: "TCP" },
        { port: 53, protocol: "UDP" },
        { name: "metrics", port: 9090, protocol: "TCP" },
      ],
      serviceAccount: "web",
      hostNetwork: true,
    });
  });
});

describe("network plugin", () => {
  const daemonSet = (name: string, containers: { name: string; args?: string[] }[] = []): DaemonSetObject => ({
    metadata: { name, namespace: "kube-system" },
    spec: { template: { spec: { containers } } },
  });

  it("knows the plugins that enforce NetworkPolicy and those that do not", () => {
    expect(detectNetworkPlugin([daemonSet("kube-proxy"), daemonSet("cilium")])).toMatchObject({
      name: "Cilium",
      enforcement: "enforces",
    });
    expect(detectNetworkPlugin([daemonSet("kube-flannel-ds")])).toMatchObject({
      name: "flannel",
      enforcement: "does-not-enforce",
    });
    expect(detectNetworkPlugin([daemonSet("kube-flannel-ds"), daemonSet("calico-node")]).name).toBe("Calico");
    expect(detectNetworkPlugin([]).enforcement).toBe("unknown");
  });

  it("reads the VPC CNI's network policy switch", () => {
    const agent = (args: string[]) =>
      daemonSet("aws-node", [{ name: "aws-node" }, { name: "aws-eks-nodeagent", args }]);

    expect(detectNetworkPlugin([agent(["--enable-network-policy=true"])]).enforcement).toBe("enforces");
    expect(detectNetworkPlugin([agent(["--enable-network-policy=false"])]).enforcement).toBe("does-not-enforce");
    expect(detectNetworkPlugin([daemonSet("aws-node")]).enforcement).toBe("does-not-enforce");
  });
});
