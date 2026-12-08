/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  check,
  client,
  clusterPolicy,
  db,
  devWeb,
  external,
  frontend,
  networkPolicy,
  tcp,
  udp,
  web,
} from "./__tests__/fixtures";

const toWeb = (spec: Record<string, unknown>) =>
  networkPolicy("prod", "web", { endpointSelector: { matchLabels: { app: "web" } }, ...spec });

describe("CiliumNetworkPolicy", () => {
  it("allows the endpoints and ports a rule names, and isolates the selected pods", () => {
    const policy = toWeb({
      ingress: [
        {
          fromEndpoints: [{ matchLabels: { "k8s:app": "frontend" } }],
          toPorts: [{ ports: [{ port: "8080", protocol: "TCP" }] }],
        },
      ],
    });

    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, web, tcp(8080)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, web, tcp(9090)).allowed).toBe(false);
    expect(check({ ciliumNetworkPolicies: [policy] }, db, web, tcp(8080)).allowed).toBe(false);
    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, db, tcp(5432)).allowed).toBe(true);
  });

  it("scopes endpoint selectors to the policy's namespace unless they name one", () => {
    const sameNamespace = toWeb({ ingress: [{ fromEndpoints: [{}] }] });
    const fromDev = toWeb({
      ingress: [{ fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": "dev" } }] }],
    });
    const byNamespaceLabel = toWeb({
      ingress: [{ fromEndpoints: [{ matchLabels: { "io.cilium.k8s.namespace.labels.team": "b" } }] }],
    });

    expect(check({ ciliumNetworkPolicies: [sameNamespace] }, frontend, web, tcp(1)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [sameNamespace] }, client, web, tcp(1)).allowed).toBe(false);
    expect(check({ ciliumNetworkPolicies: [fromDev] }, client, web, tcp(1)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [fromDev] }, frontend, web, tcp(1)).allowed).toBe(false);
    expect(check({ ciliumNetworkPolicies: [byNamespaceLabel] }, client, web, tcp(1)).allowed).toBe(false);
  });

  it("denies everything with an empty rule", () => {
    const policy = toWeb({ ingress: [{}] });

    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, web, tcp(8080)).allowed).toBe(false);
  });

  it("allows from anywhere with ports only", () => {
    const policy = toWeb({ ingress: [{ toPorts: [{ ports: [{ port: "8080" }] }] }] });

    expect(check({ ciliumNetworkPolicies: [policy] }, client, web, tcp(8080)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, external("1.2.3.4"), web, udp(8080)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, client, web, tcp(80)).allowed).toBe(false);
  });

  it("lets a deny rule win over every allow rule, Kubernetes NetworkPolicies included", () => {
    const allow = networkPolicy("prod", "allow-all", { podSelector: {}, ingress: [{}] });
    const deny = toWeb({
      ingressDeny: [{ fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": "dev" } }] }],
    });
    const verdict = check({ networkPolicies: [allow], ciliumNetworkPolicies: [deny] }, client, web, tcp(8080));

    expect(verdict.allowed).toBe(false);
    expect(verdict.ingress.reason).toMatch(/a deny rule wins over every allow rule/);
    // A deny rule isolates too: what it does not deny is denied unless something allows it.
    expect(check({ ciliumNetworkPolicies: [deny] }, frontend, web, tcp(8080)).allowed).toBe(false);
  });

  it("matches entities: cluster for pods, world for addresses outside", () => {
    const policy = toWeb({
      ingress: [{ fromEntities: ["cluster"] }, { fromEntities: ["world"], toPorts: [{ ports: [{ port: "443" }] }] }],
    });

    expect(check({ ciliumNetworkPolicies: [policy] }, client, web, tcp(8080)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, external("8.8.8.8"), web, tcp(443)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, external("8.8.8.8"), web, tcp(8080)).allowed).toBe(false);
  });

  it("does not apply CIDR rules to pods", () => {
    const policy = toWeb({ ingress: [{ fromCIDRSet: [{ cidr: "10.0.0.0/8", except: ["10.9.0.0/16"] }] }] });
    const verdict = check({ ciliumNetworkPolicies: [policy] }, client, web, tcp(8080));

    expect(verdict.allowed).toBe(false);
    expect(verdict.ingress.misses[0]).toMatch(/Cilium's CIDR rules do not apply to pods/);
    expect(check({ ciliumNetworkPolicies: [policy] }, external("10.1.2.3"), web, tcp(8080)).allowed).toBe(true);
    expect(check({ ciliumNetworkPolicies: [policy] }, external("10.9.2.3"), web, tcp(8080)).allowed).toBe(false);
  });

  it("allows at layer 4 and says that its HTTP rules are not evaluated", () => {
    const policy = toWeb({
      ingress: [
        {
          fromEndpoints: [{ matchLabels: { app: "frontend" } }],
          toPorts: [{ ports: [{ port: "http" }], rules: { http: [{ method: "GET", path: "/api" }] } }],
        },
      ],
    });
    const verdict = check({ ciliumNetworkPolicies: [policy] }, frontend, web, tcp(8080));

    expect(verdict.allowed).toBe(true);
    expect(verdict.ingress.caveats[0]).toMatch(/allowed at layer 4; its http rules then filter/);
  });

  it("does not isolate when default deny is turned off", () => {
    const policy = toWeb({
      enableDefaultDeny: { ingress: false },
      ingress: [{ fromEndpoints: [{ matchLabels: { app: "db" } }] }],
    });

    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, web, tcp(8080)).allowed).toBe(true);
  });

  it("names FQDN and Service rules as not evaluated", () => {
    const policy = networkPolicy("prod", "egress", {
      endpointSelector: { matchLabels: { app: "web" } },
      egress: [{ toFQDNs: [{ matchName: "api.example.com" }] }, { toEndpoints: [{ matchLabels: { app: "db" } }] }],
    });
    const verdict = check({ ciliumNetworkPolicies: [policy] }, web, external("93.184.216.34"), tcp(443));

    expect(verdict.allowed).toBe(false);
    expect(verdict.egress.notEvaluated).toEqual([
      "CiliumNetworkPolicy prod/egress, egress rule 1 has toFQDNs (DNS names), which is not evaluated.",
    ]);
    expect(check({ ciliumNetworkPolicies: [policy] }, web, db, tcp(5432)).allowed).toBe(true);
  });

  it("selects across namespaces in a cluster-wide policy", () => {
    const policy = clusterPolicy("web-everywhere", {
      endpointSelector: { matchLabels: { app: "web" } },
      ingress: [{ fromEndpoints: [{ matchLabels: { app: "frontend" } }] }],
    });

    expect(check({ ciliumClusterwideNetworkPolicies: [policy] }, client, devWeb, tcp(80)).allowed).toBe(false);
    expect(check({ ciliumClusterwideNetworkPolicies: [policy] }, frontend, devWeb, tcp(80)).allowed).toBe(true);
    expect(check({ ciliumClusterwideNetworkPolicies: [policy] }, client, web, tcp(80)).allowed).toBe(false);
  });

  it("reads every spec of a policy with several", () => {
    const policy = {
      metadata: { name: "two", namespace: "prod" },
      specs: [
        { endpointSelector: { matchLabels: { app: "web" } }, ingress: [{}] },
        { endpointSelector: { matchLabels: { app: "db" } }, ingress: [{}] },
      ],
    };

    expect(check({ ciliumNetworkPolicies: [policy] }, frontend, db, tcp(5432)).ingress.selectedBy).toEqual([
      { kind: "CiliumNetworkPolicy", name: "two (spec 2)", namespace: "prod" },
    ]);
  });
});

describe("CiliumNetworkPolicy in words", () => {
  it("names the namespace a selector picks by its label", () => {
    const policy = networkPolicy("prod", "web", {
      endpointSelector: { matchLabels: { app: "web" } },
      ingress: [
        { fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": "dev" } }] },
        { fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": "dev", "k8s:app": "client" } }] },
        { fromEndpoints: [{}] },
      ],
    });
    const texts = check({ ciliumNetworkPolicies: [policy] }, db, web, tcp(80)).ingress.misses;

    expect(texts.join("\n")).toContain("(from every pod in dev, on every port)");
    expect(texts.join("\n")).toContain("(from pods with app=client in dev, on every port)");
  });
});
