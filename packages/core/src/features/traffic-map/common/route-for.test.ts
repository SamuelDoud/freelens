/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { gateway, httpRoute, inputs, listener, referenceGrant, service } from "./__tests__/fixtures";
import { describeRouteAnswer } from "./describe-route-answer";
import { routeFor } from "./route-for";
import { resolveAttachments } from "./topology";

import type { TrafficInputs } from "./gateway-api";

const backend = (name: string, extra: Record<string, unknown> = {}) => ({
  backendRefs: [{ name, port: 80, ...extra }],
});

const answer = (traffic: TrafficInputs, request: Parameters<typeof routeFor>[2]) =>
  routeFor(traffic, resolveAttachments(traffic), request);

const winnerOf = (traffic: TrafficInputs, request: Parameters<typeof routeFor>[2]) => {
  const [entry] = answer(traffic, request).entries;

  return entry?.winner ? `${entry.winner.route.metadata.name}#${entry.winner.ruleIndex + 1}` : undefined;
};

const shared = gateway("infra", "public", [
  listener("http", "HTTP", 80, { allowedRoutes: { namespaces: { from: "All" } } }),
]);

describe("which route serves a request", () => {
  it("prefers an exact path to a prefix, and a longer prefix to a shorter one", () => {
    const traffic = inputs({
      gateways: [shared],
      routes: [
        httpRoute("shop", "catch-all", { namespace: "infra", name: "public" }, [backend("web")]),
        httpRoute("shop", "api", { namespace: "infra", name: "public" }, [
          { matches: [{ path: { value: "/api" } }], ...backend("api") },
          { matches: [{ path: { type: "Exact", value: "/api/login" } }], ...backend("login") },
        ]),
      ],
    });

    expect(winnerOf(traffic, { host: "shop.example.com", path: "/" })).toBe("catch-all#1");
    expect(winnerOf(traffic, { host: "shop.example.com", path: "/api/items" })).toBe("api#1");
    expect(winnerOf(traffic, { host: "shop.example.com", path: "/api/login" })).toBe("api#2");
    expect(winnerOf(traffic, { host: "shop.example.com", path: "/apis" })).toBe("catch-all#1");
  });

  it("prefers a match with the method, then with more headers, then with more query parameters", () => {
    const traffic = inputs({
      gateways: [shared],
      routes: [
        httpRoute("shop", "plain", { namespace: "infra", name: "public" }, [
          { matches: [{ path: { value: "/x" } }], ...backend("a") },
        ]),
        httpRoute("shop", "query", { namespace: "infra", name: "public" }, [
          { matches: [{ path: { value: "/x" }, queryParams: [{ name: "q", value: "1" }] }], ...backend("b") },
        ]),
        httpRoute("shop", "header", { namespace: "infra", name: "public" }, [
          { matches: [{ path: { value: "/x" }, headers: [{ name: "h", value: "1" }] }], ...backend("c") },
        ]),
        httpRoute("shop", "method", { namespace: "infra", name: "public" }, [
          { matches: [{ path: { value: "/x" }, method: "POST" }], ...backend("d") },
        ]),
      ],
    });

    expect(winnerOf(traffic, { host: "h", path: "/x?q=1", method: "POST", headers: { h: "1" } })).toBe("method#1");
    expect(winnerOf(traffic, { host: "h", path: "/x?q=1", headers: { h: "1" } })).toBe("header#1");
    expect(winnerOf(traffic, { host: "h", path: "/x?q=1" })).toBe("query#1");
    expect(winnerOf(traffic, { host: "h", path: "/x" })).toBe("plain#1");
  });

  it("breaks ties by the oldest route, then by namespace/name, then by the first rule", () => {
    const rule = { matches: [{ path: { value: "/same" } }], ...backend("svc") };
    const traffic = inputs({
      gateways: [shared],
      routes: [
        httpRoute("b", "newer", { namespace: "infra", name: "public" }, [rule], { created: "2026-03-01T00:00:00Z" }),
        httpRoute("z", "older", { namespace: "infra", name: "public" }, [rule], { created: "2026-02-01T00:00:00Z" }),
        httpRoute("a", "also-newer", { namespace: "infra", name: "public" }, [rule, rule], {
          created: "2026-03-01T00:00:00Z",
        }),
      ],
    });
    const result = answer(traffic, { host: "h", path: "/same" }).entries[0];

    expect(result.winner?.route.metadata.name).toBe("older");
    expect(
      result.candidates.map(
        (candidate) => `${candidate.route.metadata.name}#${candidate.ruleIndex + 1}: ${candidate.why}`,
      ),
    ).toEqual([
      "also-newer#1: an equal match of the older z/older takes precedence",
      "also-newer#2: an equal match of the older z/older takes precedence",
      "newer#1: an equal match of the older z/older takes precedence",
    ]);

    const sameAge = inputs({
      gateways: [shared],
      routes: [
        httpRoute("b", "second", { namespace: "infra", name: "public" }, [rule]),
        httpRoute("a", "first", { namespace: "infra", name: "public" }, [rule, rule]),
      ],
    });

    expect(winnerOf(sameAge, { host: "h", path: "/same" })).toBe("first#1");
  });

  it("gives a more specific route hostname precedence over a longer path", () => {
    const traffic = inputs({
      gateways: [shared],
      routes: [
        httpRoute(
          "shop",
          "wildcard",
          { namespace: "infra", name: "public" },
          [{ matches: [{ path: { value: "/api/v1" } }], ...backend("a") }],
          {
            hostnames: ["*.example.com"],
          },
        ),
        httpRoute("shop", "exact", { namespace: "infra", name: "public" }, [backend("b")], {
          hostnames: ["shop.example.com"],
        }),
      ],
    });
    const [entry] = answer(traffic, { host: "shop.example.com", path: "/api/v1/x" }).entries;

    expect(entry.winner?.route.metadata.name).toBe("exact");
    expect(entry.candidates[0].why).toBe(
      "the hostname shop.example.com of shop/exact is more specific than *.example.com",
    );
    expect(winnerOf(traffic, { host: "other.example.com", path: "/api/v1/x" })).toBe("wildcard#1");
  });

  it("chooses the most specific listener of a port, and answers per Gateway and port", () => {
    const edge = gateway("infra", "edge", [
      listener("any", "HTTP", 80),
      listener("shop", "HTTP", 80, { hostname: "shop.example.com" }),
      listener("tls", "HTTPS", 443, { hostname: "*.example.com" }),
    ]);
    const traffic = inputs({
      gateways: [edge],
      routes: [
        httpRoute("infra", "on-any", { name: "edge", sectionName: "any" }, [backend("a")]),
        httpRoute("infra", "on-shop", { name: "edge", sectionName: "shop" }, [backend("b")]),
        httpRoute("infra", "on-tls", { name: "edge", sectionName: "tls" }, [backend("c")]),
      ],
    });
    const result = answer(traffic, { host: "shop.example.com" });

    expect(
      result.entries.map((entry) => [
        entry.listener.name,
        entry.winner?.route.metadata.name,
        entry.passedOver.map(({ name }) => name),
      ]),
    ).toEqual([
      ["shop", "on-shop", ["any"]],
      ["tls", "on-tls", []],
    ]);
    expect(answer(traffic, { host: "shop.example.com:443" }).entries.map((entry) => entry.listener.name)).toEqual([
      "tls",
    ]);
    expect(
      answer(traffic, { host: "blog.example.org" }).entries.map((entry) => entry.winner?.route.metadata.name),
    ).toEqual(["on-any"]);
  });

  it("leaves out routes the listener refuses, and says why the others do not match", () => {
    const traffic = inputs({
      gateways: [gateway("infra", "private", [listener("http", "HTTP", 80)])],
      routes: [
        httpRoute("shop", "other-namespace", { namespace: "infra", name: "private" }, [backend("a")]),
        httpRoute("infra", "post-only", { name: "private" }, [{ matches: [{ method: "POST" }], ...backend("b") }]),
      ],
    });
    const [entry] = answer(traffic, { host: "h", path: "/" }).entries;

    expect(entry.winner).toBeUndefined();
    expect(entry.candidates.map((candidate) => candidate.why)).toEqual(["the method is GET, not POST"]);
  });

  it("describes the winner with its backends, and why a backend cannot get traffic", () => {
    const traffic = inputs({
      gateways: [shared],
      routes: [
        httpRoute("shop", "split", { namespace: "infra", name: "public" }, [
          {
            backendRefs: [
              { name: "v1", port: 80, weight: 90 },
              { name: "v2", namespace: "beta", port: 80, weight: 10 },
              { name: "v3", namespace: "gamma", port: 80, weight: 10 },
            ],
          },
        ]),
      ],
      referenceGrants: [referenceGrant("beta", "from-shop", { kind: "HTTPRoute", namespace: "shop" })],
      services: [service("shop", "v1", [8080]), service("beta", "v2")],
    });
    const text = describeRouteAnswer(
      answer(traffic, { host: "h", path: "/" }),
      traffic.referenceGrants,
      traffic.service,
    );

    expect(text).toContain("Served by HTTPRoute shop/split, rule 1");
    expect(text).toContain("Service shop/v1:80 weight 90 — not used: the Service has no port 80");
    expect(text).toContain("Service beta/v2:80 weight 10 (allowed by ReferenceGrant beta/from-shop)");
    expect(text).toContain(
      "Service gamma/v3:80 weight 10 — not used: No ReferenceGrant in gamma lets HTTPRoutes of shop send to Service v3.",
    );
  });

  it("leaves out the Gateways that serve nothing, and counts the routes of other hostnames", () => {
    const traffic = inputs({
      gateways: [
        shared,
        gateway("infra", "classless", [listener("http", "HTTP", 80)], {
          spec: { gatewayClassName: "gone", listeners: [listener("http", "HTTP", 80)] },
        }),
      ],
      routes: [
        httpRoute("shop", "here", { namespace: "infra", name: "public" }, [backend("a")], {
          hostnames: ["shop.example.com"],
        }),
        httpRoute("shop", "elsewhere", { namespace: "infra", name: "public" }, [backend("b")], {
          hostnames: ["blog.example.com"],
        }),
      ],
    });
    const result = answer(traffic, { host: "shop.example.com" });

    expect(result.entries.map(({ gateway: { metadata } }) => metadata.name)).toEqual(["public"]);
    expect(result.entries[0]).toMatchObject({ otherHostRoutes: 1, candidates: [] });
    expect(result.unserved.map(({ gateway: { metadata }, reason }) => `${metadata.name}: ${reason}`)).toEqual([
      "classless: there is no GatewayClass gone",
    ]);
    expect(describeRouteAnswer(result, [], traffic.service)).toContain(
      "Gateway infra/classless has a listener for the host but serves nothing: there is no GatewayClass gone.",
    );
  });

  it("says when no listener takes the host", () => {
    const traffic = inputs({
      gateways: [gateway("infra", "g", [listener("h", "HTTP", 80, { hostname: "a.example.com" })])],
    });

    expect(describeRouteAnswer(answer(traffic, { host: "b.example.com" }), [], traffic.service)).toBe(
      "GET b.example.com/: no HTTP or HTTPS listener of any Gateway takes the host b.example.com.",
    );
  });
});
