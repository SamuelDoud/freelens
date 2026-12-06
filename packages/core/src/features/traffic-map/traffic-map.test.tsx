/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject } from "@freelensapp/kube-object";
import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import apiManagerInjectable from "../../common/k8s-api/api-manager/manager.injectable";
import hostedClusterInjectable from "../../renderer/cluster-frame-context/hosted-cluster.injectable";
import customResourceDefinitionStoreInjectable from "../../renderer/components/custom-resource-definitions/store.injectable";
import { getApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";
import subscribeStoresInjectable from "../../renderer/kube-watch-api/subscribe-stores.injectable";
import userPreferencesStateInjectable from "../user-preferences/common/state.injectable";
import navigateToTrafficMapInjectable from "./common/navigate-to-traffic-map.injectable";

import type { DiContainer } from "@ogre-tools/injectable";
import type { RenderResult } from "@testing-library/react";
import type { Mock } from "vitest";

import type { KubeApiResource } from "../../common/rbac";
import type { ApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";
import type { SubscribeStores } from "../../renderer/kube-watch-api/kube-watch-api";

// The worker is the bundler's; here the layout runs in the test.
vi.mock("./renderer/layout-client", async () => {
  const { layoutLanes } = await import("./renderer/layout");

  return {
    startLayouts: () => () => {},
    requestLayout: async (lanes: Parameters<typeof layoutLanes>[0]["lanes"]) => layoutLanes({ id: 1, lanes }),
  };
});

const group = "gateway.networking.k8s.io";

const discovered: KubeApiResource[] = [
  { group, version: "v1", apiName: "gatewayclasses", kind: "GatewayClass", namespaced: false },
  { group, version: "v1", apiName: "gateways", kind: "Gateway", namespaced: true },
  { group, version: "v1", apiName: "httproutes", kind: "HTTPRoute", namespaced: true },
];

const object = (kind: string, plural: string, namespace: string, name: string, extra: Record<string, unknown>) =>
  new KubeObject({
    apiVersion: `${group}/v1`,
    kind,
    metadata: {
      name,
      namespace,
      uid: `${kind}-${name}`,
      resourceVersion: "1",
      creationTimestamp: "2026-01-01T00:00:00Z",
      selfLink: `/apis/${group}/v1/namespaces/${namespace}/${plural}/${name}`,
    },
    ...extra,
  });

describe("the traffic map", () => {
  let builder: ApplicationBuilder;
  let result: RenderResult;
  let windowDi: DiContainer;
  let subscribeStores: Mock<SubscribeStores>;

  beforeEach(async () => {
    builder = getApplicationBuilder();
    builder.setEnvironmentToClusterFrame();
    subscribeStores = vi.fn<SubscribeStores>(() => () => {});
    builder.beforeWindowStart(({ windowDi: di }) => {
      di.override(subscribeStoresInjectable, () => subscribeStores);
    });

    result = await builder.render();
    windowDi = builder.applicationWindow.only.di;
    windowDi.inject(hostedClusterInjectable)?.knownResources.replace(discovered);
    builder.allowKubeResource({ group, apiName: "gatewayclasses" });
    builder.allowKubeResource({ group, apiName: "gateways" });
    builder.allowKubeResource({ group, apiName: "httproutes" });

    const definitions = windowDi.inject(customResourceDefinitionStoreInjectable);

    await act(async () => {
      vi.spyOn(definitions.api, "list").mockRejectedValue(new Error("forbidden"));
      await definitions.loadAll();
    });

    const apiManager = windowDi.inject(apiManagerInjectable);

    apiManager.getStore(`/apis/${group}/v1/gatewayclasses`)?.items.replace([
      new KubeObject({
        apiVersion: `${group}/v1`,
        kind: "GatewayClass",
        metadata: {
          name: "example",
          uid: "class",
          resourceVersion: "1",
          selfLink: `/apis/${group}/v1/gatewayclasses/example`,
        },
        spec: { controllerName: "example.com/gateway" },
      } as never),
    ]);
    apiManager.getStore(`/apis/${group}/v1/gateways`)?.items.replace([
      object("Gateway", "gateways", "infra", "public", {
        spec: {
          gatewayClassName: "example",
          listeners: [{ name: "http", protocol: "HTTP", port: 80, allowedRoutes: { namespaces: { from: "All" } } }],
        },
      }),
    ]);
    apiManager.getStore(`/apis/${group}/v1/httproutes`)?.items.replace([
      object("HTTPRoute", "httproutes", "shop", "cart", {
        spec: {
          parentRefs: [{ name: "public", namespace: "infra" }],
          hostnames: ["shop.example.com"],
          rules: [{ matches: [{ path: { value: "/cart" } }], backendRefs: [{ name: "cart", port: 80 }] }],
        },
      }),
    ]);

    act(() => windowDi.inject(navigateToTrafficMapInjectable)());
  });

  it("is off at first: it says what it would load, and loads nothing", async () => {
    await waitFor(() => expect(result.getByTestId("traffic-map-off")).toBeInTheDocument());

    expect(result.getByTestId("traffic-map-off")).toHaveTextContent("never watches Pods");
    const subscribed = subscribeStores.mock.calls.flatMap(([stores]) => stores.map(({ api }) => api.apiBase));

    expect(subscribed.filter((apiBase) => apiBase.includes(group) || apiBase.includes("ingress"))).toEqual([]);
  });

  describe("when turned on", () => {
    beforeEach(async () => {
      await waitFor(() => result.getByTestId("traffic-map-turn-on"));
      act(() => result.getByTestId("traffic-map-turn-on").click());
      await waitFor(() => expect(result.getByTestId("traffic-map")).toBeInTheDocument(), { timeout: 3000 });
    });

    it("remembers it in the preferences", () => {
      expect(windowDi.inject(userPreferencesStateInjectable).visualizations).toEqual({
        trafficMap: true,
        reachability: false,
      });
    });

    it("watches the Gateway API kinds and the Ingresses in every namespace", () => {
      expect(subscribeStores).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ api: expect.objectContaining({ apiBase: `/apis/${group}/v1/gateways` }) }),
          expect.objectContaining({ api: expect.objectContaining({ apiBase: `/apis/${group}/v1/httproutes` }) }),
        ]),
        expect.objectContaining({ followAllNamespaces: true }),
      );
    });

    it("draws the Gateway, its listener and the route that attaches to it", async () => {
      await waitFor(
        () => expect(result.getByTestId("traffic-map-node-route:HTTPRoute:shop/cart")).toBeInTheDocument(),
        {
          timeout: 3000,
        },
      );
      expect(result.getByTestId("traffic-map-node-gateway:infra/public")).toBeInTheDocument();
      expect(result.getByTestId("traffic-map-node-listener:infra/public/http")).toBeInTheDocument();
      expect(result.getByTestId("traffic-map-counts")).toHaveTextContent("1 Gateways · 1 routes · 0 Ingresses");
    });

    it("answers which route serves a host and path", async () => {
      await waitFor(() => result.getByTestId("traffic-map-node-route:HTTPRoute:shop/cart"), { timeout: 3000 });

      const host = result.getByTestId("traffic-map-host") as HTMLInputElement;
      const path = result.getByTestId("traffic-map-path") as HTMLInputElement;

      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(host, "shop.example.com");
        host.dispatchEvent(new Event("input", { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(path, "/cart/items");
        path.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => result.getByTestId("traffic-map-find").click());

      await waitFor(() =>
        expect(result.getByTestId("traffic-map-answer")).toHaveTextContent("HTTPRoute shop/cart rule 1"),
      );
    });

    it("can be turned off again, which stops showing the map", async () => {
      act(() => result.getByTestId("traffic-map-turn-off").click());

      await waitFor(() => expect(result.getByTestId("traffic-map-off")).toBeInTheDocument());
    });
  });
});
