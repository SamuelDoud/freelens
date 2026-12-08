/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  check,
  client,
  clusterPolicy,
  coredns,
  db,
  frontend,
  networkPolicy,
  tcp,
  udp,
  web,
} from "./__tests__/fixtures";
import { parseCalicoSelector } from "./calico-selector";

describe("Calico selectors", () => {
  const labels = { app: "web", env: "prod", tier: "frontend-1" };

  it.each([
    ["", true],
    ["all()", true],
    ["app == 'web'", true],
    ['app == "db"', false],
    ["app != 'db'", true],
    ["missing != 'x'", true],
    ["has(env)", true],
    ["!has(env)", false],
    ["env in {'prod', 'staging'}", true],
    ["env not in {'prod'}", false],
    ["missing not in {'a'}", true],
    ["tier starts with 'front'", true],
    ["tier ends with '-2'", false],
    ["tier contains 'end'", true],
    ["app == 'web' && (env == 'dev' || has(tier))", true],
    ["app == 'web' && env == 'dev' || app == 'db'", false],
    ["global()", false],
  ])("%s is %s", (selector, expected) => {
    expect(parseCalicoSelector(selector)(labels)).toBe(expected);
  });

  it("refuses what it cannot read", () => {
    expect(() => parseCalicoSelector("app = 'web'")).toThrow();
    expect(() => parseCalicoSelector("app == 'web' &&")).toThrow();
  });
});

describe("Calico policies", () => {
  it("decides by order across GlobalNetworkPolicies, NetworkPolicies and Kubernetes NetworkPolicies", () => {
    const denyDev = clusterPolicy("deny-dev", {
      order: 100,
      selector: "projectcalico.org/namespace == 'prod'",
      ingress: [{ action: "Deny", source: { namespaceSelector: "team == 'b'" } }],
    });
    const allowAll = networkPolicy("prod", "allow-all", { podSelector: {}, ingress: [{}] });
    const verdict = check(
      { calicoGlobalNetworkPolicies: [denyDev], networkPolicies: [allowAll] },
      client,
      web,
      tcp(8080),
    );

    expect(verdict.allowed).toBe(false);
    expect(verdict.ingress.decidedBy?.policy.name).toBe("deny-dev");
    expect(
      check(
        {
          calicoGlobalNetworkPolicies: [{ ...denyDev, spec: { ...denyDev.spec, order: 2000 } }],
          networkPolicies: [allowAll],
        },
        client,
        web,
        tcp(8080),
      ).allowed,
    ).toBe(true);
  });

  it("lets a later policy allow what an earlier selecting policy did not, before the end of the tier denies", () => {
    const denyAll = networkPolicy("prod", "deny-all", { podSelector: {}, policyTypes: ["Ingress"] });
    const late = networkPolicy("prod", "late", {
      order: 2000,
      selector: "app == 'web'",
      ingress: [{ action: "Allow", protocol: "TCP", destination: { ports: ["8000:8100"] } }],
    });
    const objects = { networkPolicies: [denyAll], calicoNetworkPolicies: [late] };

    expect(check(objects, frontend, web, tcp(8080)).allowed).toBe(true);
    expect(check(objects, frontend, web, tcp(8200)).allowed).toBe(false);
    expect(check(objects, frontend, web, udp(8080)).allowed).toBe(false);
    expect(check(objects, frontend, db, tcp(8080)).ingress.reason).toMatch(/^Denied by default/);
  });

  it("skips the rest of the tier on Pass", () => {
    const pass = clusterPolicy("pass-dns", {
      order: 1,
      selector: "all()",
      types: ["Egress"],
      egress: [{ action: "Pass", protocol: "UDP", destination: { ports: [53] } }],
    });
    const denyEgress = networkPolicy("prod", "deny-egress", { podSelector: {}, policyTypes: ["Egress"] });

    expect(
      check({ calicoGlobalNetworkPolicies: [pass], networkPolicies: [denyEgress] }, web, coredns, udp(53)).allowed,
    ).toBe(true);
    expect(
      check({ calicoGlobalNetworkPolicies: [pass], networkPolicies: [denyEgress] }, web, coredns, tcp(53)).allowed,
    ).toBe(false);
  });

  it("scopes a namespaced policy's rule selectors to its namespace", () => {
    const policy = networkPolicy("prod", "from-web", {
      selector: "app == 'db'",
      ingress: [
        { action: "Allow", source: { selector: "app == 'web'" }, destination: { ports: ["pg"] }, protocol: "TCP" },
      ],
    });

    expect(check({ calicoNetworkPolicies: [policy] }, web, db, tcp(5432)).allowed).toBe(true);
    expect(check({ calicoNetworkPolicies: [policy] }, web, db, tcp(5433)).allowed).toBe(false);
    expect(
      check({ calicoNetworkPolicies: [policy] }, { ...client, labels: { app: "web" } }, db, tcp(5432)).allowed,
    ).toBe(false);
  });

  it("defaults types by the rules it has", () => {
    const egressOnly = networkPolicy("prod", "egress-only", {
      selector: "app == 'web'",
      egress: [{ action: "Allow", destination: { nets: ["10.0.0.0/8"] } }],
    });

    expect(check({ calicoNetworkPolicies: [egressOnly] }, frontend, web, tcp(8080)).ingress.selectedBy).toEqual([]);
    expect(check({ calicoNetworkPolicies: [egressOnly] }, web, db, tcp(5432)).allowed).toBe(true);
    expect(
      check({ calicoNetworkPolicies: [egressOnly] }, web, { type: "external", cidr: "8.8.8.8" }, tcp(53)).allowed,
    ).toBe(false);
  });

  it("leaves out a policy of another tier and says so", () => {
    const policy = clusterPolicy("security.deny", {
      tier: "security",
      order: 1,
      selector: "all()",
      ingress: [{ action: "Deny" }],
    });
    const verdict = check({ calicoGlobalNetworkPolicies: [policy] }, frontend, web, tcp(8080));

    expect(verdict.allowed).toBe(true);
    expect(verdict.ingress.notEvaluated[0]).toMatch(/is not evaluated: it is in the tier security/);
  });

  it("names a selector it cannot read rather than guess", () => {
    const policy = networkPolicy("prod", "odd", { selector: "app === 'web'", ingress: [{ action: "Deny" }] });
    const verdict = check({ calicoNetworkPolicies: [policy] }, frontend, web, tcp(8080));

    expect(verdict.ingress.notEvaluated[0]).toMatch(/Freelens cannot read the selector "app === 'web'"/);
  });
});
