/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { check, client, clusterPolicy, db, frontend, networkPolicy, tcp, web } from "./__tests__/fixtures";

const prodPods = { pods: { namespaceSelector: { matchLabels: { team: "a" } } } };
const fromTeamB = [{ namespaces: { matchLabels: { team: "b" } } }];

describe("AdminNetworkPolicy and BaselineAdminNetworkPolicy", () => {
  it("denies ahead of a NetworkPolicy that allows", () => {
    const anp = clusterPolicy("no-team-b", {
      priority: 10,
      subject: prodPods,
      ingress: [{ name: "deny-team-b", action: "Deny", from: fromTeamB }],
    });
    const allowAll = networkPolicy("prod", "allow-all", { podSelector: {}, ingress: [{}] });
    const verdict = check({ adminNetworkPolicies: [anp], networkPolicies: [allowAll] }, client, web, tcp(8080));

    expect(verdict.allowed).toBe(false);
    expect(verdict.ingress.reason).toBe(
      'AdminNetworkPolicy no-team-b, ingress rule "deny-team-b" denies it, ahead of every NetworkPolicy.',
    );
  });

  it("allows ahead of a NetworkPolicy that denies", () => {
    const anp = clusterPolicy("monitoring", {
      priority: 5,
      subject: { namespaces: {} },
      ingress: [{ action: "Allow", from: fromTeamB, ports: [{ portNumber: { protocol: "TCP", port: 8080 } }] }],
    });
    const denyAll = networkPolicy("prod", "deny-all", { podSelector: {}, policyTypes: ["Ingress"] });

    expect(check({ adminNetworkPolicies: [anp], networkPolicies: [denyAll] }, client, web, tcp(8080)).allowed).toBe(
      true,
    );
    expect(check({ adminNetworkPolicies: [anp], networkPolicies: [denyAll] }, client, web, tcp(9090)).allowed).toBe(
      false,
    );
  });

  it("decides by priority, lowest first", () => {
    const allow = clusterPolicy("allow", {
      priority: 20,
      subject: prodPods,
      ingress: [{ action: "Allow", from: fromTeamB }],
    });
    const deny = clusterPolicy("deny", {
      priority: 10,
      subject: prodPods,
      ingress: [{ action: "Deny", from: fromTeamB }],
    });

    expect(check({ adminNetworkPolicies: [allow, deny] }, client, web, tcp(80)).ingress.decidedBy?.policy.name).toBe(
      "deny",
    );
  });

  it("passes on to the NetworkPolicies, and then to the baseline", () => {
    const pass = clusterPolicy("pass", {
      priority: 1,
      subject: prodPods,
      ingress: [{ action: "Pass", from: fromTeamB }],
    });
    const banp = clusterPolicy("default", { subject: prodPods, ingress: [{ action: "Deny", from: fromTeamB }] });
    const allowAll = networkPolicy("prod", "allow-all", { podSelector: {}, ingress: [{}] });

    expect(
      check({ adminNetworkPolicies: [pass], baselineAdminNetworkPolicies: [banp] }, client, web, tcp(80)).allowed,
    ).toBe(false);
    expect(
      check(
        { adminNetworkPolicies: [pass], baselineAdminNetworkPolicies: [banp], networkPolicies: [allowAll] },
        client,
        web,
        tcp(80),
      ).allowed,
    ).toBe(true);
  });

  it("lets a NetworkPolicy's isolation win over the baseline", () => {
    const banp = clusterPolicy("default", { subject: prodPods, ingress: [{ action: "Allow", from: fromTeamB }] });
    const denyAll = networkPolicy("prod", "deny-all", { podSelector: {}, policyTypes: ["Ingress"] });

    expect(check({ baselineAdminNetworkPolicies: [banp] }, client, web, tcp(80)).allowed).toBe(true);
    expect(
      check({ baselineAdminNetworkPolicies: [banp], networkPolicies: [denyAll] }, client, web, tcp(80)).allowed,
    ).toBe(false);
  });

  it("matches networks, named ports and port ranges in egress rules, and says what it does not evaluate", () => {
    const anp = clusterPolicy("egress", {
      priority: 1,
      subject: prodPods,
      egress: [
        { name: "nodes", action: "Allow", to: [{ nodes: {} }] },
        {
          action: "Deny",
          to: [{ networks: ["10.0.2.0/24"] }],
          ports: [{ portRange: { protocol: "TCP", start: 1, end: 1000 } }],
        },
        {
          action: "Allow",
          to: [{ pods: { namespaceSelector: {}, podSelector: { matchLabels: { app: "db" } } } }],
          ports: [{ namedPort: "pg" }],
        },
      ],
    });

    expect(check({ adminNetworkPolicies: [anp] }, web, client, tcp(80)).allowed).toBe(false);
    expect(check({ adminNetworkPolicies: [anp] }, web, client, tcp(8080)).egress.decidedBy).toBeUndefined();

    const toDb = check({ adminNetworkPolicies: [anp] }, frontend, db, tcp(5432));

    expect(toDb.egress.decidedBy?.rule?.index).toBe(2);
    expect(toDb.egress.notEvaluated).toEqual([
      'AdminNetworkPolicy egress, egress rule "nodes" has a peer of nodes, which is not evaluated.',
    ]);
  });
});
