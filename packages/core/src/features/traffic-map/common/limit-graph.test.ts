/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { gateway, httpRoute, ingress, inputs, listener, service } from "./__tests__/fixtures";
import { buildTrafficGraph } from "./graph-model";
import { limitGraph } from "./limit-graph";

const many = (count: number) =>
  buildTrafficGraph(
    inputs({
      gateways: [
        gateway("infra", "a", [listener("http", "HTTP", 80, { allowedRoutes: { namespaces: { from: "All" } } })]),
        gateway("infra", "b", [listener("http", "HTTP", 80, { allowedRoutes: { namespaces: { from: "All" } } })]),
      ],
      routes: Array.from({ length: count }, (_, index) =>
        httpRoute(
          `ns-${index % 10}`,
          `route-${String(index).padStart(4, "0")}`,
          { namespace: "infra", name: index % 2 ? "a" : "b" },
          [{ backendRefs: [{ name: `svc-${index}`, port: 80 }] }],
        ),
      ),
      services: Array.from({ length: count }, (_, index) => service(`ns-${index % 10}`, `svc-${index}`)),
      ingresses: [
        ingress("web", "site", {
          rules: [
            { host: "x", http: { paths: [{ path: "/", pathType: "Prefix", backend: { service: { name: "site" } } }] } },
          ],
        }),
      ],
    }),
  );

describe("the part of the traffic map that is shown", () => {
  it("shows everything under the caps", () => {
    const graph = many(10);
    const limited = limitGraph(graph);

    expect(limited.nodes).toHaveLength(graph.nodes.length);
    expect(limited.total.nodes).toBe(graph.nodes.length);
  });

  it("caps the nodes and edges in whole units, never a route cut off from its Gateway", () => {
    const graph = many(500);
    const limited = limitGraph(graph, { maxNodes: 300, maxEdges: 600 });
    const shown = new Set(limited.nodes.map(({ id }) => id));
    const routes = limited.nodes.filter(({ kind }) => kind === "HTTPRoute");

    expect(limited.total.nodes).toBe(graph.nodes.length);
    expect(limited.nodes.length).toBeLessThanOrEqual(300);
    expect(limited.edges.length).toBeLessThanOrEqual(600);
    expect(routes.length).toBeGreaterThan(100);
    expect(shown.has("ingress:web/site")).toBe(true);

    for (const route of routes) {
      expect(limited.edges.some((edge) => edge.to === route.id && shown.has(edge.from))).toBe(true);
      expect(limited.edges.some((edge) => edge.from === route.id)).toBe(true);
    }
  });

  it("filters by Gateway, leaving out the Ingresses", () => {
    const limited = limitGraph(many(20), { gateway: "gateway:infra/a" });

    expect(limited.nodes.some(({ id }) => id === "gateway:infra/b")).toBe(false);
    expect(limited.nodes.some(({ lane }) => lane === "ingress")).toBe(false);
    expect(limited.nodes.filter(({ kind }) => kind === "HTTPRoute")).toHaveLength(10);
    expect(limited.nodes.some(({ id }) => id === "class:example")).toBe(true);
  });

  it("filters by namespace, keeping the shared Gateways that serve its routes", () => {
    const limited = limitGraph(many(20), { namespaces: new Set(["ns-3"]) });

    expect(limited.nodes.filter(({ kind }) => kind === "HTTPRoute").map(({ name }) => name)).toEqual([
      "route-0003",
      "route-0013",
    ]);
    expect(limited.nodes.some(({ id }) => id === "gateway:infra/a")).toBe(true);
    expect(limited.nodes.some(({ id }) => id === "gateway:infra/b")).toBe(false);
  });
});
