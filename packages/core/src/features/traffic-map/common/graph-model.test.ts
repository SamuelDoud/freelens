/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import {
  gateway,
  gatewayClass,
  httpRoute,
  ingress,
  inputs,
  listener,
  referenceGrant,
  route,
  service,
} from "./__tests__/fixtures";
import { buildTrafficGraph } from "./graph-model";

import type { TrafficGraph } from "./graph-model";

const node = (graph: TrafficGraph, id: string) => {
  const found = graph.nodes.find((candidate) => candidate.id === id);

  if (!found) throw new Error(`no node ${id} in ${graph.nodes.map(({ id: other }) => other).join(", ")}`);

  return found;
};

const edge = (graph: TrafficGraph, from: string, to: string) => {
  const found = graph.edges.find((candidate) => candidate.from === from && candidate.to === to);

  if (!found) throw new Error(`no edge ${from} -> ${to}`);

  return found;
};

const texts = (notes: readonly { text: string }[]) => notes.map(({ text }) => text).join("\n");

const toWeb = (name = "web", namespace?: string) => [
  { backendRefs: [{ name, port: 80, ...(namespace ? { namespace } : {}) }] },
];

describe("the traffic map", () => {
  it("marks the load balancers it is given verdicts for, and nothing else", () => {
    const lb = { ...service("shop", "web"), spec: { type: "LoadBalancer", ports: [{ port: 80 }] } };
    const graph = buildTrafficGraph({
      ...inputs({
        gateways: [gateway("infra", "edge", [listener("http", "HTTP", 80)])],
        routes: [httpRoute("shop", "web", { namespace: "infra", name: "edge" }, toWeb())],
        services: [lb],
        ingresses: [
          ingress("shop", "site", {
            rules: [{ http: { paths: [{ path: "/", backend: { service: { name: "web", port: { number: 80 } } } }] } }],
          }),
        ],
      }),
      loadBalancer: (kind, namespace, name) =>
        kind === "Service"
          ? { status: "warning", text: `Pending 14 min (${namespace}/${name})` }
          : kind === "Gateway"
            ? { status: "ok", text: "Healthy" }
            : undefined,
    });
    const web = node(graph, "svc:gateway:shop/web");

    expect(web.badge).toEqual({ text: "LB", status: "warning" });
    expect(texts(web.notes)).toContain("Load balancer: Pending 14 min (shop/web). Its details say why.");
    expect(node(graph, "gateway:infra/edge").badge).toEqual({ text: "LB", status: "ok" });
    expect(node(graph, "ingress:shop/site").badge).toBeUndefined();
    expect(
      buildTrafficGraph(
        inputs({ services: [lb], routes: [httpRoute("shop", "web", { namespace: "infra", name: "edge" }, toWeb())] }),
      ).nodes.some((each) => each.badge),
    ).toBe(false);
  });

  it("draws a Gateway shared by routes of several namespaces, each attached to the listeners that take it", () => {
    const shared = gateway("infra", "shared", [
      listener("http", "HTTP", 80, { allowedRoutes: { namespaces: { from: "All" } } }),
      listener("https", "HTTPS", 443, { hostname: "*.example.com", allowedRoutes: { namespaces: { from: "All" } } }),
    ]);
    const graph = buildTrafficGraph(
      inputs({
        gateways: [shared],
        routes: [
          httpRoute("shop", "shop", { namespace: "infra", name: "shared" }, toWeb(), {
            hostnames: ["shop.example.com"],
          }),
          httpRoute("blog", "blog", { namespace: "infra", name: "shared", sectionName: "http" }, toWeb()),
        ],
        services: [service("shop", "web"), service("blog", "web")],
      }),
    );

    expect(graph.edges.map(({ id }) => id).sort()).toEqual(
      [
        "class:example->gateway:infra/shared",
        "gateway:infra/shared->listener:infra/shared/http",
        "gateway:infra/shared->listener:infra/shared/https",
        "listener:infra/shared/http->route:HTTPRoute:shop/shop",
        "listener:infra/shared/https->route:HTTPRoute:shop/shop",
        "listener:infra/shared/http->route:HTTPRoute:blog/blog",
        "route:HTTPRoute:shop/shop->svc:gateway:shop/web",
        "route:HTTPRoute:blog/blog->svc:gateway:blog/web",
      ].sort(),
    );
    expect(edge(graph, "listener:infra/shared/https", "route:HTTPRoute:shop/shop").label).toBe("shop.example.com");
    expect(node(graph, "route:HTTPRoute:shop/shop").status).toBe("ok");
    expect(node(graph, "listener:infra/shared/https").detail).toBe("HTTPS :443 *.example.com");
  });

  it("refuses a route from another namespace when the listener takes its own namespace only", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "private", [listener("http", "HTTP", 80)])],
        routes: [httpRoute("shop", "shop", { namespace: "infra", name: "private" }, toWeb())],
        services: [service("shop", "web")],
      }),
    );
    const refused = edge(graph, "listener:infra/private/http", "route:HTTPRoute:shop/shop");

    expect(refused).toMatchObject({ status: "error", refused: true });
    expect(texts(refused.notes)).toContain(
      "NotAllowedByListeners: Listener http takes routes of its own namespace infra only, and the route is in shop.",
    );
    expect(node(graph, "route:HTTPRoute:shop/shop").status).toBe("error");
  });

  it("allows a route into a namespace selected by labels, and refuses one whose namespace does not match", () => {
    const selecting = gateway("infra", "g", [
      listener("http", "HTTP", 80, {
        allowedRoutes: { namespaces: { from: "Selector", selector: { matchLabels: { gateway: "yes" } } } },
      }),
    ]);
    const graph = buildTrafficGraph(
      inputs({
        gateways: [selecting],
        routes: [
          httpRoute("in", "a", { namespace: "infra", name: "g" }, toWeb()),
          httpRoute("out", "b", { namespace: "infra", name: "g" }, toWeb()),
          httpRoute("unloaded", "c", { namespace: "infra", name: "g" }, toWeb()),
        ],
        namespaces: [
          { metadata: { name: "in", labels: { gateway: "yes" } } },
          { metadata: { name: "out", labels: {} } },
        ],
      }),
    );

    expect(edge(graph, "listener:infra/g/http", "route:HTTPRoute:in/a").status).toBe("ok");
    expect(edge(graph, "listener:infra/g/http", "route:HTTPRoute:out/b").status).toBe("error");
    expect(edge(graph, "listener:infra/g/http", "route:HTTPRoute:unloaded/c").status).toBe("unknown");
  });

  it("explains a route refused for its hostnames, for a section name that does not exist, and for a missing Gateway", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("https", "HTTPS", 443, { hostname: "*.example.com" })])],
        routes: [
          httpRoute("infra", "wrong-host", { name: "g" }, toWeb(), { hostnames: ["shop.example.net"] }),
          httpRoute("infra", "wrong-section", { name: "g", sectionName: "http" }, toWeb()),
          httpRoute("infra", "no-gateway", { name: "gone" }, toWeb()),
        ],
      }),
    );

    expect(texts(edge(graph, "listener:infra/g/https", "route:HTTPRoute:infra/wrong-host").notes)).toContain(
      "NoMatchingListenerHostname",
    );
    expect(texts(edge(graph, "gateway:infra/g", "route:HTTPRoute:infra/wrong-section").notes)).toContain(
      "NoMatchingParent: Gateway infra/g has no listener named http.",
    );
    expect(node(graph, "gateway:infra/gone")).toMatchObject({ status: "error", detail: "not found" });
    expect(edge(graph, "gateway:infra/gone", "route:HTTPRoute:infra/no-gateway").refused).toBe(true);
  });

  it("follows a cross-namespace backend allowed by a ReferenceGrant, and refuses one without", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [
          gateway("infra", "g", [listener("http", "HTTP", 80, { allowedRoutes: { namespaces: { from: "All" } } })]),
        ],
        routes: [
          httpRoute("shop", "granted", { namespace: "infra", name: "g" }, toWeb("api", "backend")),
          httpRoute("blog", "not-granted", { namespace: "infra", name: "g" }, toWeb("api", "backend")),
        ],
        referenceGrants: [
          referenceGrant(
            "backend",
            "shop-to-api",
            { kind: "HTTPRoute", namespace: "shop" },
            { kind: "Service", name: "api" },
          ),
        ],
        services: [service("backend", "api")],
      }),
    );
    const granted = edge(graph, "route:HTTPRoute:shop/granted", "svc:gateway:backend/api");
    const refused = edge(graph, "route:HTTPRoute:blog/not-granted", "svc:gateway:backend/api");

    expect(granted.status).toBe("ok");
    expect(texts(granted.notes)).toContain("Crosses namespaces, allowed by ReferenceGrant backend/shop-to-api.");
    expect(refused).toMatchObject({ status: "error", refused: true });
    expect(texts(refused.notes)).toContain(
      "RefNotPermitted: No ReferenceGrant in backend lets HTTPRoutes of blog send to Service api.",
    );
    expect(node(graph, "route:HTTPRoute:blog/not-granted").status).toBe("warning");
  });

  it("marks missing backends, missing ports, and Services still being read", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("http", "HTTP", 80)])],
        routes: [
          httpRoute("infra", "r", { name: "g" }, [
            { backendRefs: [{ name: "missing", port: 80 }] },
            { backendRefs: [{ name: "other-port", port: 9090 }] },
            { backendRefs: [{ name: "loading", port: 80 }] },
            { matches: [{ path: { value: "/none" } }] },
          ]),
        ],
        services: [service("infra", "other-port", [8080])],
        unknownServices: ["infra/loading"],
      }),
    );

    expect(node(graph, "svc:gateway:infra/missing")).toMatchObject({ status: "error", detail: "not found" });
    expect(node(graph, "svc:gateway:infra/missing").object).toBeUndefined();
    expect(edge(graph, "route:HTTPRoute:infra/r", "svc:gateway:infra/missing").status).toBe("error");
    expect(texts(edge(graph, "route:HTTPRoute:infra/r", "svc:gateway:infra/other-port").notes)).toContain(
      "Service infra/other-port has no port 9090.",
    );
    expect(node(graph, "svc:gateway:infra/loading").status).toBe("unknown");
    expect(texts(node(graph, "route:HTTPRoute:infra/r").notes)).toContain(
      "Rule 4 has no backend: its requests get an error (HTTP 500).",
    );
  });

  it("finds rules shadowed by an older route with the same match on the same listener and hostname", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("http", "HTTP", 80)])],
        routes: [
          httpRoute("infra", "newer", { name: "g" }, [{ matches: [{ path: { value: "/api/" } }], ...toWeb()[0] }], {
            created: "2026-05-01T00:00:00Z",
            hostnames: ["a.example.com"],
          }),
          httpRoute("infra", "older", { name: "g" }, [{ matches: [{ path: { value: "/api" } }], ...toWeb()[0] }], {
            created: "2026-04-01T00:00:00Z",
            hostnames: ["a.example.com", "b.example.com"],
          }),
          httpRoute("infra", "other-host", { name: "g" }, [{ matches: [{ path: { value: "/api" } }], ...toWeb()[0] }], {
            created: "2026-05-01T00:00:00Z",
            hostnames: ["c.example.com"],
          }),
        ],
        services: [service("infra", "web")],
      }),
    );

    expect(node(graph, "route:HTTPRoute:infra/newer").status).toBe("warning");
    expect(texts(node(graph, "route:HTTPRoute:infra/newer").notes)).toContain(
      "Rule 1 gets no requests for a.example.com: rule 1 of HTTPRoute infra/older selects the same requests",
    );
    expect(node(graph, "route:HTTPRoute:infra/older").status).toBe("ok");
    expect(node(graph, "route:HTTPRoute:infra/other-host").status).toBe("ok");
  });

  it("reports listener conflicts on a port, and the controller's conditions with what they mean", () => {
    const graph = buildTrafficGraph(
      inputs({
        gatewayClasses: [gatewayClass("example", false)],
        gateways: [
          gateway(
            "infra",
            "g",
            [
              listener("a", "HTTP", 80),
              listener("b", "HTTP", 80),
              listener("c", "TCP", 443),
              listener("d", "HTTPS", 443),
            ],
            {
              status: {
                conditions: [
                  { type: "Accepted", status: "True", reason: "Accepted" },
                  { type: "Programmed", status: "False", reason: "AddressNotAssigned", message: "no IPs left" },
                ],
              },
            },
          ),
        ],
      }),
    );

    expect(texts(node(graph, "listener:infra/g/b").notes)).toContain(
      "HostnameConflict: Listeners b and a both take any host on port 80.",
    );
    expect(texts(node(graph, "listener:infra/g/d").notes)).toContain("ProtocolConflict");
    expect(node(graph, "gateway:infra/g").status).toBe("error");
    expect(texts(node(graph, "gateway:infra/g").notes)).toContain(
      "Programmed: False (AddressNotAssigned). No address could be assigned yet. no IPs left",
    );
    expect(node(graph, "class:example").status).toBe("error");
  });

  it("trusts the controller's status over its own reading, and says where they differ", () => {
    const accepted = httpRoute("shop", "r", { namespace: "infra", name: "g" }, toWeb());
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("http", "HTTP", 80)])],
        routes: [
          {
            ...accepted,
            status: {
              parents: [
                {
                  parentRef: { namespace: "infra", name: "g" },
                  controllerName: "example.com/gateway",
                  conditions: [{ type: "Accepted", status: "True", reason: "Accepted" }],
                },
              ],
            },
          },
        ],
      }),
    );
    const attached = edge(graph, "listener:infra/g/http", "route:HTTPRoute:shop/r");

    expect(attached.status).toBe("ok");
    expect(attached.refused).toBeUndefined();
    expect(texts(attached.notes)).toContain(
      "The rules of the specification would refuse it, but the controller accepts it.",
    );
  });

  it("takes TCP routes on TCP listeners only, and other parents as notes", () => {
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("tcp", "TCP", 5432), listener("http", "HTTP", 80)])],
        routes: [
          route("TCPRoute", "infra", "db", { parentRefs: [{ name: "g" }], rules: toWeb("postgres") }),
          route("HTTPRoute", "infra", "mesh", {
            parentRefs: [{ group: "", kind: "Service", name: "web" }],
            rules: toWeb(),
          }),
        ],
      }),
    );

    expect(edge(graph, "listener:infra/g/tcp", "route:TCPRoute:infra/db").status).toBe("ok");
    expect(graph.edges.some(({ id }) => id === "listener:infra/g/http->route:TCPRoute:infra/db")).toBe(false);
    expect(texts(node(graph, "route:HTTPRoute:infra/mesh").notes)).toContain(
      "The parent is a Service, which the traffic map does not show.",
    );
  });

  it("draws Ingresses beside: class, rules and Services, with the default backend", () => {
    const graph = buildTrafficGraph(
      inputs({
        ingressClasses: [
          {
            metadata: { name: "nginx", annotations: { "ingressclass.kubernetes.io/is-default-class": "true" } },
            spec: { controller: "k8s.io/ingress-nginx" },
          },
        ],
        ingresses: [
          ingress("shop", "shop", {
            defaultBackend: { service: { name: "fallback", port: { number: 80 } } },
            rules: [
              {
                host: "shop.example.com",
                http: {
                  paths: [
                    { path: "/api", pathType: "Prefix", backend: { service: { name: "api", port: { name: "http" } } } },
                  ],
                },
              },
            ],
          }),
        ],
        services: [service("shop", "fallback")],
      }),
    );

    expect(edge(graph, "iclass:nginx", "ingress:shop/shop").status).toBe("ok");
    expect(node(graph, "irule:shop/shop/0/0")).toMatchObject({
      name: "shop.example.com/api",
      detail: "Prefix",
      status: "error",
    });
    expect(edge(graph, "ingress:shop/shop", "svc:ingress:shop/fallback").label).toBe("default");
    expect(node(graph, "svc:ingress:shop/api").status).toBe("error");
  });

  it("expands a Service to its endpoints, at most twenty, and counts the rest", () => {
    const endpoints = Array.from({ length: 23 }, (_, index) => ({
      name: `10.0.0.${index}`,
      pod: `web-${index}`,
      ready: index !== 0,
      terminating: false,
    }));
    const graph = buildTrafficGraph(
      inputs({
        gateways: [gateway("infra", "g", [listener("http", "HTTP", 80)])],
        routes: [httpRoute("infra", "r", { name: "g" }, toWeb())],
        services: [service("infra", "web")],
        endpoints: new Map([["infra/web", { endpoints }]]),
      }),
    );

    expect(graph.nodes.filter(({ kind }) => kind === "Endpoint")).toHaveLength(20);
    expect(node(graph, "more:gateway:infra/web").name).toBe("3 more");
    expect(node(graph, "ep:gateway:infra/web/10.0.0.0")).toMatchObject({ status: "error", name: "web-0" });
    expect(texts(node(graph, "svc:gateway:infra/web").notes)).toContain("22 of 23 endpoints are ready.");
  });

  describe("endpoints of every Service", () => {
    const build = (
      endpoints: Map<string, never> | undefined,
      endpointsRead: { namespaces: Set<string>; onlyNotReady: boolean },
    ) =>
      buildTrafficGraph(
        inputs({
          gateways: [gateway("infra", "g", [listener("http", "HTTP", 80)])],
          routes: [httpRoute("infra", "r", { name: "g" }, toWeb())],
          services: [service("infra", "web")],
          ...(endpoints ? { endpoints } : {}),
          endpointsRead,
        }),
      );
    const both = [
      { name: "10.0.0.1", pod: "web-1", ready: true, terminating: false },
      { name: "10.0.0.2", pod: "web-2", ready: false, terminating: false },
    ];

    it("shows the endpoints of a Service of a namespace that was read", () => {
      const graph = build(new Map([["infra/web", { endpoints: both }]]) as never, {
        namespaces: new Set(["infra"]),
        onlyNotReady: false,
      });

      expect(graph.nodes.filter(({ kind }) => kind === "Endpoint")).toHaveLength(2);
    });

    it("shows only the not-ready ones, and counts all of them in the note", () => {
      const graph = build(new Map([["infra/web", { endpoints: both, onlyNotReady: true }]]) as never, {
        namespaces: new Set(["infra"]),
        onlyNotReady: true,
      });

      expect(graph.nodes.filter(({ kind }) => kind === "Endpoint").map(({ name }) => name)).toEqual(["web-2"]);
      expect(texts(node(graph, "svc:gateway:infra/web").notes)).toContain("1 of 2 endpoints are ready.");
    });

    it("shows a Service without EndpointSlices as having no endpoints", () => {
      const graph = build(undefined, { namespaces: new Set(["infra"]), onlyNotReady: false });

      expect(texts(node(graph, "svc:gateway:infra/web").notes)).toContain(
        "It has no endpoints: no Pod serves its traffic.",
      );
    });

    it("leaves a namespace that was not read alone", () => {
      const graph = build(undefined, { namespaces: new Set(["other"]), onlyNotReady: false });

      expect(graph.nodes.some(({ kind }) => kind === "Endpoint")).toBe(false);
      expect(texts(node(graph, "svc:gateway:infra/web").notes)).not.toContain(
        "It has no endpoints: no Pod serves its traffic.",
      );
    });
  });
});
