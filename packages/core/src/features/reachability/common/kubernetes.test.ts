/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  check,
  client,
  coredns,
  db,
  devWeb,
  external,
  frontend,
  networkPolicy,
  pod,
  tcp,
  udp,
  web,
} from "./__tests__/fixtures";
import { policyTypesOf } from "./kubernetes";

const denyAllIngress = networkPolicy("prod", "deny-all", { podSelector: {}, policyTypes: ["Ingress"] });

describe("Kubernetes NetworkPolicy", () => {
  it("allows everything while no policy selects either pod", () => {
    const verdict = check({}, frontend, web, tcp(8080));

    expect(verdict.allowed).toBe(true);
    expect(verdict.ingress.selectedBy).toEqual([]);
    expect(verdict.ingress.reason).toMatch(/no policy selects the destination for ingress/);
  });

  it("denies by default once a policy selects the destination for ingress, and leaves egress alone", () => {
    const verdict = check({ networkPolicies: [denyAllIngress] }, frontend, web, tcp(8080));

    expect(verdict.allowed).toBe(false);
    expect(verdict.egress.allowed).toBe(true);
    expect(verdict.ingress.reason).toMatch(/^Denied by default: NetworkPolicy prod\/deny-all selects the destination/);
    expect(verdict.ingress.decidedBy).toEqual({
      policy: { kind: "NetworkPolicy", name: "deny-all", namespace: "prod" },
    });
  });

  describe("policyTypes when the API server did not fill them in", () => {
    it("is Ingress for a policy without rules", () => {
      expect(policyTypesOf({})).toEqual({ ingress: true, egress: false });
    });

    it("is Ingress and Egress for a policy with egress rules, so it also denies all ingress", () => {
      const egressOnly = networkPolicy("prod", "egress-only", {
        podSelector: { matchLabels: { app: "web" } },
        egress: [{ to: [{ podSelector: { matchLabels: { app: "db" } } }] }],
      });

      expect(check({ networkPolicies: [egressOnly] }, frontend, web, tcp(8080)).ingress.allowed).toBe(false);
      expect(check({ networkPolicies: [egressOnly] }, web, db, tcp(5432)).allowed).toBe(true);
      expect(check({ networkPolicies: [egressOnly] }, web, frontend, tcp(80)).egress.allowed).toBe(false);
    });

    it("ignores egress rules when policyTypes leaves Egress out", () => {
      const policy = networkPolicy("prod", "ingress-only", {
        podSelector: {},
        policyTypes: ["Ingress"],
        ingress: [{}],
        egress: [],
      });

      expect(check({ networkPolicies: [policy] }, web, client, tcp(80)).egress.selectedBy).toEqual([]);
    });
  });

  it("allows everything with an empty rule, and nothing with no rules", () => {
    const allowAll = networkPolicy("prod", "allow-all", { podSelector: {}, policyTypes: ["Ingress"], ingress: [{}] });
    const emptyFrom = networkPolicy("prod", "empty-from", {
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [{ from: [], ports: [] }],
    });
    const noRules = networkPolicy("prod", "no-rules", { podSelector: {}, policyTypes: ["Ingress"], ingress: [] });

    expect(check({ networkPolicies: [allowAll] }, client, web, udp(9999)).allowed).toBe(true);
    expect(check({ networkPolicies: [emptyFrom] }, external("8.8.8.8"), web, tcp(1)).allowed).toBe(true);
    expect(check({ networkPolicies: [noRules] }, frontend, web, tcp(8080)).allowed).toBe(false);
  });

  it("takes a podSelector peer from the policy's own namespace only", () => {
    const policy = networkPolicy("prod", "from-web", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
    });

    expect(check({ networkPolicies: [policy] }, web, db, tcp(5432)).allowed).toBe(true);

    const fromOtherNamespace = check({ networkPolicies: [policy] }, devWeb, db, tcp(5432));

    expect(fromOtherNamespace.allowed).toBe(false);
    expect(fromOtherNamespace.ingress.misses[0]).toMatch(/the pod is in dev, the rule selects pods in prod/);
  });

  it("reads namespaceSelector and podSelector in one peer as both, and in two peers as either", () => {
    const both = networkPolicy("prod", "both", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [
        { from: [{ namespaceSelector: { matchLabels: { team: "b" } }, podSelector: { matchLabels: { app: "web" } } }] },
      ],
    });
    const either = networkPolicy("prod", "either", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [
        {
          from: [
            { namespaceSelector: { matchLabels: { team: "b" } } },
            { podSelector: { matchLabels: { app: "web" } } },
          ],
        },
      ],
    });

    expect(check({ networkPolicies: [both] }, devWeb, db, tcp(5432)).allowed).toBe(true);
    expect(check({ networkPolicies: [both] }, client, db, tcp(5432)).allowed).toBe(false);
    expect(check({ networkPolicies: [both] }, web, db, tcp(5432)).allowed).toBe(false);
    expect(check({ networkPolicies: [either] }, client, db, tcp(5432)).allowed).toBe(true);
    expect(check({ networkPolicies: [either] }, web, db, tcp(5432)).allowed).toBe(true);
    expect(check({ networkPolicies: [either] }, frontend, db, tcp(5432)).allowed).toBe(false);
  });

  it("selects every namespace with an empty namespaceSelector, and matchExpressions", () => {
    const anyNamespace = networkPolicy("prod", "any-namespace", {
      podSelector: {},
      ingress: [{ from: [{ namespaceSelector: {} }] }],
    });
    const notTeamB = networkPolicy("prod", "not-team-b", {
      podSelector: {},
      ingress: [
        { from: [{ namespaceSelector: { matchExpressions: [{ key: "team", operator: "NotIn", values: ["b"] }] } }] },
      ],
    });

    expect(check({ networkPolicies: [anyNamespace] }, coredns, web, tcp(8080)).allowed).toBe(true);
    expect(check({ networkPolicies: [anyNamespace] }, external("8.8.8.8"), web, tcp(8080)).allowed).toBe(false);
    expect(check({ networkPolicies: [notTeamB] }, coredns, web, tcp(8080)).allowed).toBe(true);
    expect(check({ networkPolicies: [notTeamB] }, client, web, tcp(8080)).allowed).toBe(false);
  });

  it("matches ipBlock with except against addresses and ranges", () => {
    const policy = networkPolicy("prod", "office", {
      podSelector: { matchLabels: { app: "web" } },
      ingress: [{ from: [{ ipBlock: { cidr: "192.168.1.0/24", except: ["192.168.1.128/25"] } }] }],
    });

    expect(check({ networkPolicies: [policy] }, external("192.168.1.5"), web, tcp(8080)).allowed).toBe(true);
    expect(check({ networkPolicies: [policy] }, external("192.168.1.0/26"), web, tcp(8080)).allowed).toBe(true);
    expect(check({ networkPolicies: [policy] }, external("192.168.1.130"), web, tcp(8080)).allowed).toBe(false);

    const partly = check({ networkPolicies: [policy] }, external("192.168.0.0/16"), web, tcp(8080));

    expect(partly.allowed).toBe(false);
    expect(partly.ingress.misses[0]).toMatch(/only partly inside 192.168.1.0\/24/);
  });

  it("matches ipBlock against a pod's IP, and says that not every plugin does", () => {
    const policy = networkPolicy("prod", "pod-range", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [{ from: [{ ipBlock: { cidr: "10.0.2.0/24" } }] }],
    });
    const verdict = check({ networkPolicies: [policy] }, client, db, tcp(5432));

    expect(verdict.allowed).toBe(true);
    expect(verdict.ingress.caveats[0]).toMatch(/Cilium among them/);
  });

  it("matches IPv6 blocks", () => {
    const policy = networkPolicy("prod", "v6", {
      podSelector: { matchLabels: { app: "web" } },
      ingress: [{ from: [{ ipBlock: { cidr: "2001:db8::/32", except: ["2001:db8:ff::/48"] } }] }],
    });

    expect(check({ networkPolicies: [policy] }, external("2001:db8:1::5"), web, tcp(8080)).allowed).toBe(true);
    expect(check({ networkPolicies: [policy] }, external("2001:db8:ff::5"), web, tcp(8080)).allowed).toBe(false);
    expect(check({ networkPolicies: [policy] }, external("10.0.0.1"), web, tcp(8080)).allowed).toBe(false);
  });

  describe("ports", () => {
    const ports = (ports: unknown[]) =>
      networkPolicy("prod", "ports", { podSelector: {}, policyTypes: ["Ingress"], ingress: [{ ports }] });

    it("defaults the protocol to TCP", () => {
      expect(check({ networkPolicies: [ports([{ port: 8080 }])] }, frontend, web, tcp(8080)).allowed).toBe(true);
      expect(check({ networkPolicies: [ports([{ port: 8080 }])] }, frontend, web, udp(8080)).allowed).toBe(false);
    });

    it("takes a range up to endPort", () => {
      const range = ports([{ protocol: "TCP", port: 32000, endPort: 32768 }]);

      expect(check({ networkPolicies: [range] }, frontend, web, tcp(32000)).allowed).toBe(true);
      expect(check({ networkPolicies: [range] }, frontend, web, tcp(32768)).allowed).toBe(true);
      expect(check({ networkPolicies: [range] }, frontend, web, tcp(32769)).allowed).toBe(false);
    });

    it("takes every port of a protocol when the port is left out", () => {
      const allUdp = ports([{ protocol: "UDP" }]);

      expect(check({ networkPolicies: [allUdp] }, frontend, web, udp(1234)).allowed).toBe(true);
      expect(check({ networkPolicies: [allUdp] }, frontend, web, tcp(1234)).allowed).toBe(false);
    });

    it("resolves a named port on the pod that takes the connection", () => {
      const named = ports([{ port: "http" }]);

      expect(check({ networkPolicies: [named] }, frontend, web, tcp(8080)).allowed).toBe(true);
      expect(check({ networkPolicies: [named] }, frontend, web, tcp(80)).allowed).toBe(false);
      // db declares no port named http.
      expect(check({ networkPolicies: [named] }, frontend, db, tcp(8080)).allowed).toBe(false);
    });

    it("resolves a named port of an egress rule on the destination pod", () => {
      const egress = networkPolicy("prod", "to-pg", {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Egress"],
        egress: [{ ports: [{ port: "pg" }] }],
      });

      expect(check({ networkPolicies: [egress] }, web, db, tcp(5432)).allowed).toBe(true);
      expect(check({ networkPolicies: [egress] }, web, external("10.9.9.9"), tcp(5432)).allowed).toBe(false);
    });

    it("counts only rules without ports when no port is given", () => {
      const verdict = check({ networkPolicies: [ports([{ port: 8080 }])] }, frontend, web, tcp());

      expect(verdict.allowed).toBe(false);
      expect(verdict.ingress.misses[0]).toMatch(/no port was given/);
      expect(check({ networkPolicies: [ports([{ protocol: "TCP" }])] }, frontend, web, tcp()).allowed).toBe(true);
    });

    it("names the port as the reason when only the port does not match", () => {
      const policy = networkPolicy("prod", "fe-only", {
        podSelector: { matchLabels: { app: "web" } },
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "frontend" } } }], ports: [{ port: 8080 }] }],
      });
      const verdict = check({ networkPolicies: [policy] }, frontend, web, tcp(9090));

      expect(verdict.ingress.misses[0]).toBe(
        "NetworkPolicy prod/fe-only, ingress rule 1 (from pods with app=frontend in prod, on TCP 8080) does not match: it allows only TCP 8080.",
      );
    });
  });

  it("allows what any selecting policy allows: the union", () => {
    const fromFrontend = networkPolicy("prod", "from-frontend", {
      podSelector: { matchLabels: { app: "web" } },
      ingress: [{ from: [{ podSelector: { matchLabels: { role: "fe" } } }], ports: [{ port: 8080 }] }],
    });
    const fromDev = networkPolicy("prod", "from-dev", {
      podSelector: { matchLabels: { app: "web" } },
      ingress: [{ from: [{ namespaceSelector: { matchLabels: { team: "b" } } }], ports: [{ port: 9090 }] }],
    });
    const objects = { networkPolicies: [denyAllIngress, fromFrontend, fromDev] };

    expect(check(objects, frontend, web, tcp(8080)).allowed).toBe(true);
    expect(check(objects, frontend, web, tcp(8080)).ingress.decidedBy?.policy.name).toBe("from-frontend");
    expect(check(objects, client, web, tcp(9090)).allowed).toBe(true);
    expect(check(objects, client, web, tcp(8080)).allowed).toBe(false);
    expect(check(objects, frontend, web, tcp(9090)).allowed).toBe(false);
    expect(check(objects, frontend, web, tcp(9090)).ingress.selectedBy.map(({ name }) => name)).toEqual([
      "deny-all",
      "from-frontend",
      "from-dev",
    ]);
  });

  it("needs both the source's egress and the destination's ingress", () => {
    const egressDeny = networkPolicy("dev", "deny-egress", { podSelector: {}, policyTypes: ["Egress"] });
    const verdict = check({ networkPolicies: [egressDeny] }, client, web, tcp(8080));

    expect(verdict.allowed).toBe(false);
    expect(verdict.egress.allowed).toBe(false);
    expect(verdict.ingress.allowed).toBe(true);
  });

  it("denies DNS under a default deny of egress until a rule allows port 53", () => {
    const denyEgress = networkPolicy("prod", "deny-egress", { podSelector: {}, policyTypes: ["Egress"] });
    const allowDns = networkPolicy("prod", "allow-dns", {
      podSelector: {},
      policyTypes: ["Egress"],
      egress: [
        {
          to: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } } }],
          ports: [{ protocol: "UDP", port: 53 }],
        },
      ],
    });

    expect(check({ networkPolicies: [denyEgress] }, web, coredns, udp(53)).allowed).toBe(false);
    expect(check({ networkPolicies: [denyEgress, allowDns] }, web, coredns, udp(53)).allowed).toBe(true);
    expect(check({ networkPolicies: [denyEgress, allowDns] }, web, coredns, tcp(53)).allowed).toBe(false);
    expect(check({ networkPolicies: [denyEgress, allowDns] }, web, db, tcp(5432)).allowed).toBe(false);
  });

  it("does not apply to a pod on the host's network", () => {
    const hostPod = pod("prod", "agent", { app: "web" }, "192.168.0.10", [], { hostNetwork: true });
    const verdict = check({ networkPolicies: [denyAllIngress] }, frontend, hostPod, tcp(8080));

    expect(verdict.allowed).toBe(true);
    expect(verdict.ingress.applies).toBe(false);
  });

  it("evaluates a pod given by its namespace and labels", () => {
    const policy = networkPolicy("prod", "from-web", {
      podSelector: { matchLabels: { app: "db" } },
      ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
    });
    const anyPod = { type: "pod" as const, namespace: "prod", labels: {}, ips: [], ports: [] };

    expect(check({ networkPolicies: [policy] }, anyPod, db, tcp(5432)).allowed).toBe(false);
    expect(check({ networkPolicies: [policy] }, { ...anyPod, labels: { app: "web" } }, db, tcp(5432)).allowed).toBe(
      true,
    );
  });

  it("says when a namespace's labels are not known", () => {
    const policy = networkPolicy("prod", "from-team-b", {
      podSelector: {},
      ingress: [{ from: [{ namespaceSelector: { matchLabels: { team: "b" } } }] }],
    });
    const stranger = pod("unknown", "x", {}, "10.0.9.9");

    expect(check({ networkPolicies: [policy] }, stranger, web, tcp(8080)).ingress.misses[0]).toMatch(
      /the labels of namespace unknown are not known/,
    );
  });
});
