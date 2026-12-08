/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { check, frontend, networkPolicy, tcp, web } from "./__tests__/fixtures";
import { describeVerdict } from "./describe";
import { formatEndpointSpec, parseEndpointText } from "./endpoint-text";

describe("endpoint text", () => {
  it.each([
    ["prod/web-0", { type: "pod", namespace: "prod", name: "web-0" }],
    ["prod", { type: "labels", namespace: "prod", labels: {} }],
    ["prod:app=web,tier=api", { type: "labels", namespace: "prod", labels: { app: "web", tier: "api" } }],
    ["10.0.0.0/8", { type: "address", cidr: "10.0.0.0/8" }],
    ["fd00::1", { type: "address", cidr: "fd00::1" }],
  ])("reads %s", (text, spec) => {
    expect(parseEndpointText(text)).toEqual(spec);
    expect(formatEndpointSpec(parseEndpointText(text)!)).toBe(text);
  });

  it.each(["", "a/b/c", "prod:app", "/web"])("refuses %j", (text) => {
    expect(parseEndpointText(text)).toBeUndefined();
  });
});

describe("a verdict in words", () => {
  it("gives the answer, each side's policies and why nothing allows it", () => {
    const policy = networkPolicy("prod", "web", {
      podSelector: { matchLabels: { app: "web" } },
      ingress: [{ from: [{ podSelector: { matchLabels: { app: "api" } } }] }],
    });

    expect(describeVerdict(check({ networkPolicies: [policy] }, frontend, web, tcp(8080)))).toEqual([
      "DENIED: prod/frontend → prod/web on TCP 8080.",
      "Egress of the source: allowed. Allowed: no policy selects the source for egress, so it is not isolated.",
      "Ingress of the destination: denied. Denied by default: NetworkPolicy prod/web selects the destination for ingress, and no rule of it allows this connection.",
      "  Selected by: NetworkPolicy prod/web.",
      "  Why no rule allows it:",
      "  - NetworkPolicy prod/web, ingress rule 1 (from pods with app=api in prod, on every port) does not match: the pod does not have app=api.",
    ]);
  });
});
