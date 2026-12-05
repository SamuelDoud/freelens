/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, runInAction } from "mobx";
import { describe, expect, it, vi } from "vitest";
import { TrafficMapSourceImpl } from "./traffic-map-source.injectable";

const store = (apiBase: string, items: unknown[] = []) =>
  observable(
    {
      api: { apiBase, isNamespaced: true, kind: "X" },
      items: observable.array(items, { deep: false }),
      isLoaded: false,
      failedLoading: false,
      getByName: () => undefined,
    },
    {},
    { deep: false },
  );

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setup = (get: (path: string, query?: Record<string, string | number>) => Promise<unknown>) => {
  const gateways = store("/apis/gateway.networking.k8s.io/v1/gateways", [
    { metadata: { namespace: "infra", name: "g" }, spec: { gatewayClassName: "example", listeners: [] } },
  ]);
  const httpRoutes = store("/apis/gateway.networking.k8s.io/v1/httproutes");
  const stores = new Map<string, unknown>([
    [gateways.api.apiBase, gateways],
    [httpRoutes.api.apiBase, httpRoutes],
  ]);
  const unsubscribe = vi.fn();
  const subscribeStores = vi.fn(() => unsubscribe);
  const ingresses = store("/apis/networking.k8s.io/v1/ingresses");
  const source = new TrafficMapSourceImpl({
    knownResources: () => [
      { group: "gateway.networking.k8s.io", version: "v1", apiName: "gateways", kind: "Gateway", namespaced: true },
      { group: "gateway.networking.k8s.io", version: "v1", apiName: "httproutes", kind: "HTTPRoute", namespaced: true },
      {
        group: "gateway.networking.k8s.io",
        version: "v1beta1",
        apiName: "httproutes",
        kind: "HTTPRoute",
        namespaced: true,
      },
    ],
    getStore: (apiBase) => stores.get(apiBase) as never,
    ingresses: ingresses as never,
    ingressClasses: store("/apis/networking.k8s.io/v1/ingressclasses") as never,
    services: store("/api/v1/services") as never,
    namespaces: store("/api/v1/namespaces") as never,
    subscribeStores,
    get: vi.fn(get),
  });

  return { source, subscribeStores, unsubscribe, gateways, httpRoutes, ingresses };
};

describe("the traffic map's source", () => {
  it("watches the served Gateway API kinds and the Ingresses while open, and nothing once closed", () => {
    const { source, subscribeStores, unsubscribe, gateways, httpRoutes, ingresses } = setup(async () => ({}));

    expect(subscribeStores).not.toHaveBeenCalled();

    const close = source.open();
    const closeAgain = source.open();

    expect(subscribeStores).toHaveBeenCalledTimes(1);
    expect(subscribeStores).toHaveBeenCalledWith(
      [gateways, httpRoutes, ingresses, expect.anything()],
      expect.objectContaining({ followAllNamespaces: true }),
    );
    expect(source.status.get()).toMatchObject({
      kinds: [
        { kind: "Gateway", version: "v1" },
        { kind: "HTTPRoute", version: "v1" },
      ],
      loading: true,
    });
    expect(source.inputs().gateways).toHaveLength(1);

    close();
    expect(unsubscribe).not.toHaveBeenCalled();
    closeAgain();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("reads a few Services one by one and many of a namespace in one list, telling missing from unreadable", async () => {
    const get = vi.fn(async (path: string) => {
      if (path === "/api/v1/namespaces/big/services") {
        return { items: ["a", "b", "c", "d"].map((name) => ({ metadata: { namespace: "big", name } })), metadata: {} };
      }

      if (path.endsWith("/services/there")) return { metadata: { namespace: "small", name: "there" } };
      if (path.endsWith("/services/gone")) throw { code: 404, message: "not found" };

      throw { code: 403, message: "forbidden" };
    });
    const { source } = setup(get);
    const close = source.open();
    const lookup = (key: string) => {
      const [namespace, name] = key.split("/");

      return source.inputs().service(namespace, name);
    };
    const keys = ["big/a", "big/b", "big/c", "big/d", "big/e", "small/there", "small/gone", "secret/x"];

    expect(keys.map(lookup)).toEqual(keys.map(() => undefined));

    await source.whenServicesRead(keys, 1000);

    expect(Object.fromEntries(keys.map((key) => [key, lookup(key)?.state]))).toEqual({
      "big/a": "found",
      "big/b": "found",
      "big/c": "found",
      "big/d": "found",
      "big/e": "missing",
      "small/there": "found",
      "small/gone": "missing",
      "secret/x": "unknown",
    });
    expect(lookup("secret/x")).toEqual({ state: "unknown", reason: "You may not read the Services of secret." });
    expect(get.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v1/namespaces/big/services",
      "/api/v1/namespaces/secret/services/x",
      "/api/v1/namespaces/small/services/gone",
      "/api/v1/namespaces/small/services/there",
    ]);

    close();
    expect(lookup("big/a")).toBeUndefined();
  });

  it("expands a Service to its endpoints from its EndpointSlices, and forgets them when collapsed", async () => {
    const get = vi.fn(async () => ({
      items: [
        {
          endpoints: [
            {
              addresses: ["10.0.0.2"],
              conditions: { ready: false },
              targetRef: { kind: "Pod", name: "web-2" },
              nodeName: "n1",
            },
            { addresses: ["10.0.0.1"], conditions: {}, targetRef: { kind: "Pod", name: "web-1" } },
            { addresses: ["10.0.0.3"], conditions: { ready: false, terminating: true } },
          ],
        },
      ],
    }));
    const { source } = setup(get);
    const close = source.open();

    source.expand("shop/web");
    await vi.waitFor(() => expect(source.inputs().endpoints?.get("shop/web")).toBeDefined());

    expect(get).toHaveBeenCalledWith("/apis/discovery.k8s.io/v1/namespaces/shop/endpointslices", {
      labelSelector: "kubernetes.io/service-name=web",
    });
    expect(source.inputs().endpoints?.get("shop/web")).toEqual({
      endpoints: [
        { name: "10.0.0.1", ready: true, terminating: false, pod: "web-1" },
        { name: "10.0.0.2", ready: false, terminating: false, pod: "web-2", node: "n1" },
        { name: "10.0.0.3", ready: false, terminating: true },
      ],
    });

    source.collapse("shop/web");
    expect(source.inputs().endpoints?.has("shop/web")).toBe(false);
    expect(source.isExpanded("shop/web")).toBe(false);
    close();
    await flush();
  });

  it("follows the stores' items", () => {
    const { source, httpRoutes } = setup(async () => ({}));
    const close = source.open();

    runInAction(() => httpRoutes.items.push({ metadata: { namespace: "a", name: "r" }, spec: {} }));

    expect(source.inputs().routes).toEqual([
      { kind: "HTTPRoute", metadata: { namespace: "a", name: "r" }, spec: {}, status: undefined },
    ]);
    close();
  });
});
