/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { blockContains, blockSize, parseBlock } from "../addresses";
import { analyzeGateway, analyzeIngress, analyzeService } from "../analyze";
import { awsLbNameOfHost, ingressCloudRefs, inTreeAwsLbName, serviceCloudRefs } from "../cloud-refs";
import { l2Announcer, poolUsages } from "../metallb";
import { pendingReason } from "../pending";
import { contextOf, l2Status, metallbKinds, minutesAgo, node, now, pod, pool, service } from "./fixtures";

import type { CloudLbState } from "../cloud";
import type { K8sObject } from "../objects";

describe("address blocks", () => {
  it("counts ranges and CIDRs, and tests membership", () => {
    const range = parseBlock("192.168.10.240-192.168.10.250");
    const cidr = parseBlock("10.0.0.0/30");
    const v6 = parseBlock("fc00::/120");

    expect(range && blockSize(range)).toBe(11n);
    expect(cidr && blockSize(cidr)).toBe(4n);
    expect(v6 && blockSize(v6)).toBe(256n);
    expect(range && blockContains(range, "192.168.10.245")).toBe(true);
    expect(range && blockContains(range, "192.168.10.251")).toBe(false);
    expect(v6 && blockContains(v6, "fc00::ff")).toBe(true);
    expect(parseBlock("not an address")).toBeUndefined();
    expect(parseBlock("10.0.0.9-10.0.0.1")).toBeUndefined();
  });
});

describe("MetalLB", () => {
  const nodes = ["a", "b", "c"].map((name) => node(name));

  it("counts a shared address once, and what is left of a pool", () => {
    const services = [
      service("ns", "one", { ip: "192.168.10.240" }),
      service("ns", "two", { ip: "192.168.10.240" }),
      service("ns", "three", { ip: "192.168.10.241" }),
      service("ns", "outside", { ip: "10.1.1.1" }),
    ];
    const [usage] = poolUsages([pool("main", ["192.168.10.240-192.168.10.250"])], services);

    expect(usage).toMatchObject({ size: 11, used: 2, free: 9, large: false });
  });

  it("reads the announcer from the label, not a stale status, and never a node that does not exist", () => {
    const svc = service("games", "valheim", { ip: "192.168.10.241" });

    expect(l2Announcer(svc, [l2Status("games", "valheim", "b", "c")], nodes)).toBe("b");
    expect(l2Announcer(svc, [l2Status("games", "valheim", "gone", "ip-10-0-1-58")], nodes)).toBeUndefined();
    expect(l2Announcer(svc, [l2Status("games", "valheim", "gone", "c")], nodes)).toBe("c");
    expect(l2Announcer(svc, [l2Status("other", "valheim", "b", "b")], nodes)).toBeUndefined();
  });
});

describe("why a load balancer is pending", () => {
  const pending = (options: Parameters<typeof service>[2] = {}) =>
    service("app", "web", { createdMinutesAgo: 20, ...options });

  it("names a class no installed controller handles", () => {
    const svc = pending({ lbClass: "example.com/nothing" });

    expect(pendingReason(svc, contextOf({ services: [svc] }))).toMatch(/loadBalancerClass is example.com\/nothing/);
  });

  it("says when the cluster has no implementation and no Service got an address", () => {
    const svc = pending();

    expect(pendingReason(svc, contextOf({ services: [svc], nodes: [node("a")] }))).toMatch(
      /no load-balancer implementation/,
    );
  });

  it("does not claim that when another Service got an address", () => {
    const svc = pending();
    const other = service("app", "other", { ip: "203.0.113.10" });

    expect(pendingReason(svc, contextOf({ services: [svc, other] }))).toBeUndefined();
  });

  it("finds the MetalLB reasons: a missing pool, an address outside the pools, a held address, full pools", () => {
    const pools = [pool("main", ["192.168.10.240-192.168.10.241"])];
    const holder = service("other", "holder", { ip: "192.168.10.240" });
    const context = (svc: K8sObject, extra: K8sObject[] = []) =>
      contextOf({ servedKinds: metallbKinds, metallbPools: pools, services: [svc, holder, ...extra] });

    const named = pending({ annotations: { "metallb.io/address-pool": "missing" } });
    const outside = pending({ annotations: { "metallb.io/loadBalancerIPs": "10.9.9.9" } });
    const held = pending({ annotations: { "metallb.universe.tf/loadBalancerIPs": "192.168.10.240" } });
    const shared = pending({
      annotations: { "metallb.io/loadBalancerIPs": "192.168.10.240", "metallb.io/allow-shared-ip": "k" },
    });
    const full = pending();

    expect(pendingReason(named, context(named))).toMatch(/pool missing, which does not exist/);
    expect(pendingReason(outside, context(outside))).toMatch(/10.9.9.9, which is in no MetalLB address pool/);
    expect(pendingReason(held, context(held))).toMatch(/other\/holder holds/);
    expect(pendingReason(shared, context(shared))).toMatch(/other\/holder holds/);
    expect(pendingReason(full, context(full, [service("x", "y", { ip: "192.168.10.241" })]))).toMatch(
      /pools it may use are full: main \(2 of 2 used\)/,
    );
    expect(pendingReason(full, context(full))).toBeUndefined();
  });

  it("finds a pool that does not assign to the namespace", () => {
    const svc = pending();
    const pools = [pool("main", ["192.168.10.0/24"], { serviceAllocation: { namespaces: ["prod"] } })];

    expect(pendingReason(svc, contextOf({ servedKinds: metallbKinds, metallbPools: pools, services: [svc] }))).toMatch(
      /No MetalLB address pool assigns addresses on its own to the namespace app/,
    );
  });

  it("reads Cilium's condition and k3s ServiceLB pods that cannot run", () => {
    const cilium = {
      ...pending(),
      status: {
        loadBalancer: {},
        conditions: [
          {
            type: "cilium.io/IPAMRequestSatisfied",
            status: "False",
            reason: "no_pool",
            message: "There are no enabled CiliumLoadBalancerIPPools",
          },
        ],
      },
    };

    expect(
      pendingReason(cilium, contextOf({ servedKinds: ["cilium.io/CiliumLoadBalancerIPPool"], services: [cilium] })),
    ).toMatch(/IPAMRequestSatisfied: no_pool/);

    const k3s = pending();
    const svclb = {
      ...pod("kube-system", "svclb-web-1", {
        labels: { "svccontroller.k3s.cattle.io/svcname": "web", "svccontroller.k3s.cattle.io/svcnamespace": "app" },
        phase: "Pending",
      }),
    };
    const withCondition = {
      ...svclb,
      status: {
        phase: "Pending",
        conditions: [
          {
            type: "PodScheduled",
            status: "False",
            message: "0/3 nodes are available: 3 node(s) didn't have free ports",
          },
        ],
      },
    };

    expect(pendingReason(k3s, contextOf({ systemPods: [withCondition], services: [k3s] }))).toMatch(
      /didn't have free ports/,
    );
  });
});

describe("a LoadBalancer Service", () => {
  const nodes = ["a", "b", "c"].map((name) => node(name));
  const metallb = { servedKinds: metallbKinds, nodes };

  it("is healthy, and not suspicious, when all is well", () => {
    const svc = service("ingress-nginx", "controller", {
      ip: "192.168.10.240",
      annotations: { "metallb.io/ip-allocated-from-pool": "main-pool" },
    });
    const pods = [pod("ingress-nginx", "controller-1", { labels: { app: "controller" }, ip: "10.0.0.1" })];
    const report = analyzeService(
      svc,
      contextOf({ ...metallb, pods, l2Statuses: [l2Status("ingress-nginx", "controller", "b", "ip-10-0-1-58")] }),
    );

    expect(report.verdict).toEqual({ status: "ok", text: "Healthy" });
    expect(report.suspicious).toBe(false);
    expect(report.rows[0].text).toBe("192.168.10.240 · MetalLB, pool main-pool, announced by node b");
  });

  it("finds traffic dropped at an announcer without a local endpoint", () => {
    const svc = service("games", "valheim", { ip: "192.168.10.241", local: true, healthCheckNodePort: 32251 });
    const pods = [pod("games", "valheim-0", { labels: { app: "valheim" }, node: "c" })];
    const report = analyzeService(
      svc,
      contextOf({ ...metallb, pods, l2Statuses: [l2Status("games", "valheim", "a", "a")] }),
    );

    expect(report.verdict).toEqual({ status: "error", text: "Traffic dropped at node a" });
    expect(report.blackHole).toMatch(/arrives at node a/);
    expect(report.suspicious).toBe(true);
  });

  it("explains the Local policy when the announcer has the endpoint", () => {
    const svc = service("games", "valheim", { ip: "192.168.10.241", local: true, healthCheckNodePort: 32251 });
    const pods = [pod("games", "valheim-0", { labels: { app: "valheim" }, node: "c" })];
    const report = analyzeService(
      svc,
      contextOf({ ...metallb, pods, l2Statuses: [l2Status("games", "valheim", "c", "a")] }),
    );

    expect(report.verdict.status).toBe("ok");
    expect(report.rows.find((row) => row.label === "Traffic policy")?.text).toBe(
      "Local: ready endpoints on 1 node of 3; the others answer 503 on the health-check port 32251 and get no traffic",
    );
  });

  it("is pending after five minutes, with the reason", () => {
    const svc = service("app", "web", { createdMinutesAgo: 14 });
    const report = analyzeService(svc, contextOf({ services: [svc], nodes }));

    expect(report.verdict).toEqual({ status: "warning", text: "Pending 14 min" });
    expect(report.rows.find((row) => row.label === "Why")?.text).toMatch(/no load-balancer implementation/);
    expect(analyzeService(service("app", "new", { createdMinutesAgo: 1 }), contextOf()).verdict.status).toBe("unknown");
  });

  it("has no ready endpoints, and a named port no pod declares", () => {
    const svc = service("app", "web", { ip: "203.0.113.10", ports: [{ port: 443, targetPort: "https" }] });
    const pods = [
      pod("app", "web-1", { labels: { app: "web" }, ready: false, ports: [{ name: "http", containerPort: 8080 }] }),
    ];
    const report = analyzeService(svc, contextOf({ pods }));

    expect(report.verdict).toEqual({ status: "error", text: "No ready endpoints" });
    expect(report.rows.find((row) => row.label === "Ports")?.lines?.[0].text).toMatch(/named https/);
  });

  it("tells a named port no pod declares from the EndpointSlices when the pods are not known", () => {
    const svc = service("app", "api", {
      ip: "203.0.113.52",
      ports: [
        { name: "http", port: 80, targetPort: "http" },
        { name: "https", port: 443, targetPort: "https" },
      ] as never,
    });
    const report = analyzeService(svc, contextOf(), {
      endpoints: [{ ready: true, terminating: false }],
      slicePorts: ["http"],
    });

    expect(report.rows.find((row) => row.label === "Ports")?.lines?.map((line) => line.text)).toEqual([
      "No pod the Service selects declares a container port named https: those pods get no traffic on it.",
    ]);
  });

  it("reads failing readiness gates of the load balancer", () => {
    const svc = service("app", "web", { ip: "203.0.113.10" });
    const gate = {
      type: "target-health.elbv2.k8s.aws/k8s-app-web-1234",
      status: "False",
      reason: "Target.Timeout",
      message: "Request timed out",
    };
    const pods = [
      pod("app", "web-1", { labels: { app: "web" }, gates: [gate], ready: false }),
      pod("app", "web-2", { labels: { app: "web" } }),
    ];
    const report = analyzeService(svc, contextOf({ pods }));

    expect(report.rows.find((row) => row.label === "Health check")?.lines?.[0].text).toBe(
      "pod web-1: Target.Timeout: Request timed out",
    );
    expect(report.suspicious).toBe(true);
  });

  describe("with the cloud's target health", () => {
    const awsNodes = [
      node("ip-a", { providerID: "aws:///us-west-2a/i-0aaaaaaaaaaaaaaaa" }),
      node("ip-b", { providerID: "aws:///us-west-2b/i-0bbbbbbbbbbbbbbbb" }),
    ];
    const cloud = (states: [string, string, string?][]): CloudLbState => ({
      state: "ready",
      result: {
        cloud: "aws",
        loadBalancers: [{ name: "a1b2", type: "Network Load Balancer", state: "active" }],
        groups: [
          {
            label: "port 80",
            targetType: "instance",
            targets: states.map(([id, state, reason]) => ({
              id,
              state: state as never,
              ...(reason ? { reason } : {}),
            })),
          },
        ],
        notes: [],
        readAt: now,
      },
    });

    it("greys out the nodes the Local policy explains, and flags the others", () => {
      const svc = service("app", "web", { hostname: "a1b2-0123456789abcdef.elb.us-west-2.amazonaws.com", local: true });
      const pods = [pod("app", "web-1", { labels: { app: "web" }, node: "ip-a" })];
      const report = analyzeService(svc, contextOf({ pods, nodes: awsNodes, cloud: "aws" }), {
        cloud: cloud([
          ["i-0aaaaaaaaaaaaaaaa", "healthy"],
          ["i-0bbbbbbbbbbbbbbbb", "unhealthy", "Target.FailedHealthChecks"],
        ]),
      });
      const group = report.rows.find((row) => row.label === "port 80");

      expect(report.verdict).toEqual({ status: "ok", text: "Healthy: 1 target healthy" });
      expect(group?.text).toBe("1 healthy, 1 expected unhealthy");
      expect(group?.lines?.[0]).toEqual({
        status: "unknown",
        text: "node ip-b: unhealthy, as expected: no ready endpoint on this node, and the Local policy keeps traffic on the node",
      });
      expect(JSON.stringify(report.rows)).not.toMatch(/i-0/);
    });

    it("is unhealthy with no healthy target, and degraded with some", () => {
      const svc = service("app", "web", { hostname: "a1b2-0123456789abcdef.elb.us-west-2.amazonaws.com" });
      const pods = [pod("app", "web-1", { labels: { app: "web" }, node: "ip-a" })];
      const context = contextOf({ pods, nodes: awsNodes, cloud: "aws" });
      const none = analyzeService(svc, context, {
        cloud: cloud([["i-0aaaaaaaaaaaaaaaa", "unhealthy", "Target.Timeout"]]),
      });
      const some = analyzeService(svc, context, {
        cloud: cloud([
          ["i-0aaaaaaaaaaaaaaaa", "healthy"],
          ["i-0bbbbbbbbbbbbbbbb", "unhealthy", "Target.Timeout"],
          ["i-0ffffffffffffffff", "unhealthy"],
        ]),
      });

      expect(none.verdict).toEqual({ status: "error", text: "Unhealthy: 0 of 1 target healthy" });
      expect(none.rows.find((row) => row.label === "port 80")?.lines?.[0].text).toBe(
        "node ip-a: unhealthy (Target.Timeout: the health checks timed out)",
      );
      expect(some.verdict).toEqual({ status: "warning", text: "Degraded: 2 of 3 targets unhealthy" });
      expect(
        some.rows.some((row) => row.text === "1 target is not a pod or a node Freelens knows of this cluster."),
      ).toBe(true);
    });
  });
});

describe("cloud references", () => {
  it("parses load balancer names from AWS DNS names", () => {
    expect(awsLbNameOfHost("k8s-app-web-0a1b2c3d4e-0123456789abcdef.elb.us-west-2.amazonaws.com")).toBe(
      "k8s-app-web-0a1b2c3d4e",
    );
    expect(awsLbNameOfHost("internal-k8s-app-alb-1234567890.us-west-2.elb.amazonaws.com")).toBe("k8s-app-alb");
    expect(awsLbNameOfHost("a1b2c3-123.cn-north-1.elb.amazonaws.com.cn")).toBe("a1b2c3");
    expect(awsLbNameOfHost("example.com")).toBeUndefined();
    expect(inTreeAwsLbName("1d2a3b4c-5e6f-7a8b-9c0d-1e2f3a4b5c6d")).toBe("a1d2a3b4c5e6f7a8b9c0d1e2f3a4b5c6");
  });

  it("takes target groups from TargetGroupBindings, else the in-tree name, else nothing off the cloud", () => {
    const svc = service("app", "web", { uid: "1d2a3b4c-5e6f-7a8b-9c0d-1e2f3a4b5c6d" });
    const binding: K8sObject = {
      metadata: { name: "k8s-app-web", namespace: "app", labels: { "service.k8s.aws/stack-name": "web" } },
      spec: {
        serviceRef: { name: "web", port: 80 },
        targetGroupARN: "arn:aws:elasticloadbalancing:us-west-2:111122223333:targetgroup/k8s-app-web/0123456789abcdef",
      },
    };

    expect(serviceCloudRefs(svc, contextOf({ cloud: "aws", targetGroupBindings: [binding] }))).toEqual([
      { cloud: "aws", type: "target-groups", targetGroups: [{ arn: binding.spec.targetGroupARN, label: "port 80" }] },
    ]);
    expect(serviceCloudRefs(svc, contextOf({ cloud: "aws" }))).toEqual([
      {
        cloud: "aws",
        type: "load-balancer",
        name: "a1d2a3b4c5e6f7a8b9c0d1e2f3a4b5c6",
        classic: true,
        service: "app/web",
      },
    ]);
    expect(serviceCloudRefs(svc, contextOf())).toEqual([]);
  });

  it("reads GKE's NEG status and Ingress-GCE's backends", () => {
    const svc = service("app", "web", {
      annotations: {
        "cloud.google.com/neg-status": JSON.stringify({
          network_endpoint_groups: { "80": "k8s1-0a1b2c3d-app-web-80-0a1b2c3d" },
          zones: ["us-central1-a", "us-central1-b"],
        }),
      },
    });

    expect(serviceCloudRefs(svc, contextOf({ cloud: "gcp" }))).toEqual([
      {
        cloud: "gcp",
        type: "negs",
        negs: [
          { name: "k8s1-0a1b2c3d-app-web-80-0a1b2c3d", zone: "us-central1-a", label: "port 80, us-central1-a" },
          { name: "k8s1-0a1b2c3d-app-web-80-0a1b2c3d", zone: "us-central1-b", label: "port 80, us-central1-b" },
        ],
      },
    ]);

    const ingress: K8sObject = {
      metadata: {
        name: "shop",
        namespace: "app",
        annotations: {
          "ingress.kubernetes.io/backends": JSON.stringify({ "k8s1-0a1b2c3d-app-web-80-0a1b2c3d": "UNHEALTHY" }),
        },
      },
      spec: { rules: [{ http: { paths: [{ backend: { service: { name: "web", port: { number: 80 } } } }] } }] },
    };

    expect(ingressCloudRefs(ingress, contextOf({ cloud: "gcp" }))).toEqual([
      { cloud: "gcp", type: "backend-services", names: ["k8s1-0a1b2c3d-app-web-80-0a1b2c3d"], regional: false },
    ]);
    expect(analyzeIngress(ingress, contextOf()).verdict).toEqual({ status: "error", text: "1 of 1 backend unhealthy" });
  });
});

describe("an Ingress", () => {
  it("shows its controller's Service, found by the address, and a backend port that does not exist", () => {
    const controller = service("ingress-nginx", "ingress-nginx-controller", {
      ip: "192.168.10.240",
      createdMinutesAgo: 600,
    });
    const backend = service("app", "web", { type: "ClusterIP", ports: [{ port: 80, targetPort: 8080 }] });
    const ingress: K8sObject = {
      metadata: { name: "shop", namespace: "app", creationTimestamp: minutesAgo(60) },
      spec: {
        ingressClassName: "nginx",
        rules: [{ http: { paths: [{ backend: { service: { name: "web", port: { number: 8443 } } } }] } }],
      },
      status: { loadBalancer: { ingress: [{ ip: "192.168.10.240" }] } },
    };
    const report = analyzeIngress(
      ingress,
      contextOf({
        services: [controller, backend],
        pods: [],
        ingressClasses: [{ metadata: { name: "nginx" }, spec: { controller: "k8s.io/ingress-nginx" } }],
      }),
    );

    expect(report.related).toEqual([
      expect.objectContaining({
        role: "Controller Service",
        namespace: "ingress-nginx",
        name: "ingress-nginx-controller",
      }),
    ]);
    expect(report.rows.find((row) => row.label === "Controller")?.text).toBe("class nginx · k8s.io/ingress-nginx");
    expect(report.rows.find((row) => row.label === "Backends")?.lines?.[0].text).toBe(
      "web: the Service has no port 8443",
    );
    expect(report.verdict.status).toBe("error");
  });
});

describe("an Ingress whose Services are looked up one by one", () => {
  it("says a backend is missing only when the lookup knows it does not exist", () => {
    const ingress: K8sObject = {
      metadata: { name: "shop", namespace: "app" },
      spec: {
        rules: [
          {
            http: {
              paths: [
                { backend: { service: { name: "gone", port: { number: 80 } } } },
                { backend: { service: { name: "unreadable", port: { number: 80 } } } },
              ],
            },
          },
        ],
      },
    };
    const report = analyzeIngress(
      ingress,
      contextOf({ services: [], lookupService: (_, name) => (name === "gone" ? null : undefined) }),
    );

    expect(report.rows.find((row) => row.label === "Backends")?.lines?.map((line) => line.text)).toEqual([
      "gone: the Service does not exist",
    ]);
  });
});

describe("a Gateway", () => {
  const gateway = (conditions: object[], generation = 2): K8sObject => ({
    kind: "Gateway",
    metadata: { name: "web", namespace: "infra", generation, creationTimestamp: minutesAgo(60) },
    spec: { gatewayClassName: "eg", listeners: [{ name: "http", port: 80, protocol: "HTTP" }] },
    status: { conditions, addresses: [{ type: "IPAddress", value: "203.0.113.20" }], listeners: [] },
  });

  it("is not programmed after the grace, but a condition of an older generation does not count", () => {
    const programmed = (status: string, minutes: number, observedGeneration = 2) => ({
      type: "Programmed",
      status,
      reason: status === "True" ? "Programmed" : "AddressNotAssigned",
      observedGeneration,
      lastTransitionTime: minutesAgo(minutes),
    });

    expect(analyzeGateway(gateway([programmed("False", 10)]), contextOf()).verdict).toEqual({
      status: "error",
      text: "Not programmed: AddressNotAssigned",
    });
    expect(analyzeGateway(gateway([programmed("False", 1)]), contextOf()).verdict.status).not.toBe("error");
    expect(analyzeGateway(gateway([programmed("False", 10, 1)]), contextOf()).verdict.status).not.toBe("error");
  });

  it("finds its data-plane Service by label, and routes it refuses", () => {
    const dataPlane = {
      ...service("envoy-gateway-system", "envoy-infra-web", { createdMinutesAgo: 30 }),
      metadata: {
        ...service("envoy-gateway-system", "envoy-infra-web").metadata,
        creationTimestamp: minutesAgo(30),
        labels: {
          "gateway.envoyproxy.io/owning-gateway-name": "web",
          "gateway.envoyproxy.io/owning-gateway-namespace": "infra",
        },
      },
    };
    const route: K8sObject = {
      kind: "HTTPRoute",
      metadata: { name: "shop", namespace: "app", generation: 1 },
      status: {
        parents: [
          {
            parentRef: { name: "web", namespace: "infra" },
            conditions: [
              {
                type: "ResolvedRefs",
                status: "False",
                reason: "BackendNotFound",
                observedGeneration: 1,
                lastTransitionTime: minutesAgo(30),
              },
            ],
          },
        ],
      },
    };
    const report = analyzeGateway(
      gateway([]),
      contextOf({ services: [dataPlane], routes: [route], nodes: [node("a")] }),
    );

    expect(report.related[0]).toMatchObject({
      name: "envoy-infra-web",
      verdict: { status: "warning", text: "Pending 30 min" },
    });
    expect(report.rows.find((row) => row.label === "Routes")?.lines?.[0].text).toMatch(
      /^HTTPRoute app\/shop: ResolvedRefs: False \(BackendNotFound\)/,
    );
    expect(report.suspicious).toBe(true);
  });
});

void now;
