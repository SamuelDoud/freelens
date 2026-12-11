/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { l2Status, minutesAgo, node, now, pod, pool, service } from "../../../load-balancers/common/__tests__/fixtures";
import { runChecks } from "../all-checks";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CloudLbState } from "../../../load-balancers/common/cloud";
import type { K8sObject } from "../../../load-balancers/common/objects";
import type { ResourceRef } from "../custom/custom-check";
import type { CheckInputs } from "../finding";

const kube = (objects: K8sObject[]) =>
  objects.map((object) => ({ selfLink: `/x/${object.metadata.name}`, ...object })) as unknown as KubeObject[];

const found = (given: Partial<CheckInputs> & { custom?: Record<string, K8sObject[]> }, prefix = "") => {
  const { custom = {}, ...inputs } = given;

  return runChecks({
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
    objectsOf: (ref: ResourceRef) => kube(custom[ref.kind] ?? []),
    loadBalancers: { served: (group) => group === "metallb.io" },
    now,
    ...inputs,
  })
    .filter((finding) => finding.checkId.startsWith(prefix))
    .map((finding) => `${finding.severity} ${finding.checkId} ${finding.name}: ${finding.message}`);
};

const nodes = kube(["a", "b", "c"].map((name) => node(name)));

describe("the load-balancer checks", () => {
  it("find nothing on a cluster without load balancers", () => {
    const plain = service("app", "web", { type: "ClusterIP" });

    expect(found({ services: kube([plain]), nodes }, "lb-")).toEqual([]);
  });

  it("find a pending load balancer after five minutes, with why, and a pool running out", () => {
    const held = Array.from({ length: 10 }, (_, index) =>
      service("app", `held-${index}`, { ip: `192.168.10.${240 + index}`, selector: {} }),
    );
    const pending = service("app", "new", {
      createdMinutesAgo: 20,
      annotations: { "metallb.io/loadBalancerIPs": "192.168.10.240" },
    });
    const young = service("app", "young", { createdMinutesAgo: 2 });

    expect(
      found(
        {
          services: kube([...held, pending, young]),
          nodes,
          custom: { IPAddressPool: [pool("main-pool", ["192.168.10.240-192.168.10.250"])] },
        },
        "lb-",
      ),
    ).toEqual([
      "warning lb-pending new: No address for 20 min: It asks for 192.168.10.240, which app/held-0 holds, without the same metallb.io/allow-shared-ip key.",
      "info lb-pool-exhausted main-pool: 1 address of 11 free",
    ]);
  });

  it("find a full pool, naming the Services waiting for it", () => {
    const held = Array.from({ length: 4 }, (_, index) =>
      service("app", `held-${index}`, { ip: `10.0.0.${index}`, selector: {} }),
    );
    const pending = service("app", "new", { createdMinutesAgo: 20 });

    expect(
      found(
        { services: kube([...held, pending]), nodes, custom: { IPAddressPool: [pool("small", ["10.0.0.0/30"])] } },
        "lb-pool",
      ),
    ).toEqual(["warning lb-pool-exhausted small: No address free: 4 of 4 used; pending: app/new"]);
  });

  it("find traffic dropped at an announcer without a local endpoint", () => {
    const svc = service("games", "valheim", { ip: "192.168.10.241", local: true, healthCheckNodePort: 32251 });
    const pods = kube([pod("games", "valheim-0", { labels: { app: "valheim" }, node: "c" })]);

    expect(
      found(
        { services: kube([svc]), pods, nodes, custom: { ServiceL2Status: [l2Status("games", "valheim", "a", "c")] } },
        "lb-announcer",
      ),
    ).toEqual([
      "critical lb-announcer-no-endpoint valheim: Traffic to 192.168.10.241 arrives at node a, which announces it and has no ready endpoint of the Service: the Local policy drops it there.",
    ]);
  });

  it("raise the Service checks to critical for a load balancer with an address", () => {
    const external = service("app", "web", { ip: "203.0.113.10" });
    const internal = service("app", "internal", { type: "ClusterIP" });
    const pods = kube([
      pod("app", "web-1", { labels: { app: "web" }, ready: false }),
      pod("app", "internal-1", { labels: { app: "internal" }, ready: false }),
    ]);

    expect(found({ services: kube([external, internal]), pods, nodes }, "service-no-ready")).toEqual([
      "critical service-no-ready-pods web: 1 pods match app=web, none is ready",
      "warning service-no-ready-pods internal: 1 pods match app=internal, none is ready",
    ]);
  });

  it("find a named port no pod declares, on load balancers only, and an Ingress port the Service lacks", () => {
    const lb = service("app", "web", { ip: "203.0.113.10", ports: [{ port: 443, targetPort: "https" }] });
    const internal = service("app", "internal", { type: "ClusterIP", ports: [{ port: 443, targetPort: "https" }] });
    const pods = kube([
      pod("app", "web-1", { labels: { app: "web" }, ports: [{ name: "http", containerPort: 8080 }] }),
      pod("app", "internal-1", { labels: { app: "internal" } }),
    ]);
    const ingress = {
      kind: "Ingress",
      metadata: { name: "shop", namespace: "app", uid: "ing" },
      spec: { rules: [{ http: { paths: [{ backend: { service: { name: "internal", port: { number: 80 } } } }] } }] },
    };

    expect(found({ services: kube([lb, internal]), pods, nodes, ingresses: kube([ingress]) }, "service-port")).toEqual([
      "warning service-port-name-missing web: No pod it selects declares a container port named https",
    ]);
    expect(
      found(
        { services: kube([lb, internal]), pods, nodes, ingresses: kube([ingress]) },
        "ingress-missing-service-port",
      ),
    ).toEqual(["warning ingress-missing-service-port shop: Service internal has no port 80"]);
  });

  it("find pods failing the load balancer's readiness gate, past the grace", () => {
    const svc = service("app", "web", { type: "ClusterIP" });
    const gate = (minutes: number) => ({
      type: "target-health.elbv2.k8s.aws/k8s-app-web-0a1b2c3d4e",
      status: "False",
      reason: "Target.ResponseCodeMismatch",
      lastTransitionTime: minutesAgo(minutes),
    });
    const pods = kube([
      pod("app", "web-1", { labels: { app: "web" }, gates: [gate(10)], ready: false }),
      pod("app", "web-2", { labels: { app: "web" }, gates: [{ ...gate(0), status: "True" }] }),
    ]);
    const starting = kube([pod("app", "web-1", { labels: { app: "web" }, gates: [gate(1)], ready: false })]);

    expect(found({ services: kube([svc]), pods, nodes }, "lb-readiness")).toEqual([
      "warning lb-readiness-gate-failing web: 1 of 2 pods fail the load balancer's health check: Target.ResponseCodeMismatch",
    ]);
    expect(found({ services: kube([svc]), pods: starting, nodes }, "lb-readiness")).toEqual([]);
  });

  it("read unhealthy cloud targets and a failed load balancer from the sweep", () => {
    const svc = service("app", "web", {
      hostname: "k8s-app-web-0a1b2c3d4e-0123456789abcdef.elb.us-west-2.amazonaws.com",
    });
    const pods = kube([pod("app", "web-1", { labels: { app: "web" }, ip: "10.0.1.5" })]);
    const cloud: CloudLbState = {
      state: "ready",
      result: {
        cloud: "aws",
        loadBalancers: [{ name: "k8s-app-web-0a1b2c3d4e", type: "Network Load Balancer", state: "active_impaired" }],
        groups: [
          {
            label: "port 80",
            targetType: "ip",
            targets: [{ id: "10.0.1.5", ip: "10.0.1.5", state: "unhealthy", reason: "Target.Timeout" }],
          },
        ],
        notes: [],
        readAt: now,
      },
    };

    expect(
      found(
        {
          services: kube([svc]),
          pods,
          nodes,
          loadBalancers: {
            served: () => false,
            cloud: "aws",
            sweep: { readAt: now, results: { [svc.metadata.uid ?? ""]: cloud } },
          },
        },
        "lb-",
      ),
    ).toEqual([
      "critical lb-targets-unhealthy web: Unhealthy: 0 of 1 target healthy: pod web-1 (node node-a): unhealthy (Target.Timeout: the health checks timed out)",
      "warning lb-cloud-state web: Network Load Balancer k8s-app-web-0a1b2c3d4e is impaired",
    ]);
  });

  it("find Ingress-GCE backends reported UNHEALTHY", () => {
    const ingress = {
      kind: "Ingress",
      metadata: {
        name: "shop",
        namespace: "app",
        uid: "ing",
        annotations: {
          "ingress.kubernetes.io/backends": JSON.stringify({ "k8s1-a": "HEALTHY", "k8s1-b": "UNHEALTHY" }),
        },
      },
      spec: {},
    };

    expect(found({ ingresses: kube([ingress]) }, "ingress-gce")).toEqual([
      "warning ingress-gce-backend-unhealthy shop: 1 of 2 backends UNHEALTHY: k8s1-b",
    ]);
  });

  it("find a Gateway not programmed, a listener in conflict and a refused route, past the grace", () => {
    const condition = (type: string, status: string, reason: string, minutes = 10) => ({
      type,
      status,
      reason,
      observedGeneration: 1,
      lastTransitionTime: minutesAgo(minutes),
    });
    const gateway = {
      kind: "Gateway",
      metadata: { name: "web", namespace: "infra", uid: "gw", generation: 1 },
      spec: { gatewayClassName: "eg", listeners: [{ name: "http", port: 80, protocol: "HTTP" }] },
      status: {
        conditions: [condition("Accepted", "True", "Accepted"), condition("Programmed", "False", "AddressNotAssigned")],
        listeners: [
          {
            name: "http",
            conditions: [
              condition("Conflicted", "True", "HostnameConflict"),
              condition("ResolvedRefs", "False", "InvalidCertificateRef", 1),
            ],
          },
        ],
      },
    };
    const route = {
      kind: "HTTPRoute",
      metadata: { name: "shop", namespace: "app", uid: "rt", generation: 1 },
      status: {
        parents: [
          {
            parentRef: { name: "web", namespace: "infra" },
            conditions: [condition("Accepted", "False", "NotAllowedByListeners")],
          },
        ],
      },
    };

    expect(found({ custom: { Gateway: [gateway], HTTPRoute: [route] } }, "gateway-")).toEqual([
      "critical gateway-not-ready web: Programmed: False (AddressNotAssigned). No address could be assigned yet.",
      "warning gateway-listener-not-ready web: Listener http: Conflicted: True (HostnameConflict). Another listener on the same port has the same hostname.",
    ]);
    expect(found({ custom: { Gateway: [gateway], HTTPRoute: [route] } }, "route-")).toEqual([
      "warning route-not-accepted shop: infra/web: Accepted: False (NotAllowedByListeners). The listener does not take routes of this kind, or from this namespace (allowedRoutes).",
    ]);
  });
});
