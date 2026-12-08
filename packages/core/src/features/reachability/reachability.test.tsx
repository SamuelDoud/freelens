/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Namespace, NetworkPolicy } from "@freelensapp/kube-object";
import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import namespaceStoreInjectable from "../../renderer/components/namespaces/store.injectable";
import networkPolicyStoreInjectable from "../../renderer/components/network-policies/store.injectable";
import { getApplicationBuilder } from "../../renderer/components/test-utils/get-application-builder";
import subscribeStoresInjectable from "../../renderer/kube-watch-api/subscribe-stores.injectable";
import userPreferencesStateInjectable from "../user-preferences/common/state.injectable";
import navigateToReachabilityInjectable from "./common/navigate-to-reachability.injectable";
import reachabilityApiInjectable from "./renderer/reachability-api.injectable";

import type { DiContainer } from "@ogre-tools/injectable";
import type { RenderResult } from "@testing-library/react";
import type { Mock } from "vitest";

import type { SubscribeStores } from "../../renderer/kube-watch-api/kube-watch-api";
import type { ReachabilityQuery } from "./common/navigate-to-reachability.injectable";

// The worker and the layout are the bundler's; the page's answers do not need them.
vi.mock("./renderer/flows-client", () => ({ startFlows: () => () => {}, requestFlows: () => new Promise(() => {}) }));
vi.mock("../traffic-map/renderer/layout-client", () => ({
  startLayouts: () => () => {},
  requestLayout: () => new Promise(() => {}),
}));

const namespace = (name: string, labels: Record<string, string>) =>
  new Namespace({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: { name, labels, uid: `ns-${name}`, resourceVersion: "1", selfLink: `/api/v1/namespaces/${name}` },
  });

const policy = (name: string, spec: Record<string, unknown>) =>
  new NetworkPolicy({
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: {
      name,
      namespace: "prod",
      uid: `np-${name}`,
      resourceVersion: "1",
      selfLink: `/apis/networking.k8s.io/v1/namespaces/prod/networkpolicies/${name}`,
    },
    spec: spec as never,
  });

describe("reachability", () => {
  let result: RenderResult;
  let windowDi: DiContainer;
  let subscribeStores: Mock<SubscribeStores>;
  let requested: string[];

  beforeEach(async () => {
    const builder = getApplicationBuilder();

    builder.setEnvironmentToClusterFrame();
    subscribeStores = vi.fn<SubscribeStores>(() => () => {});
    requested = [];
    builder.beforeWindowStart(({ windowDi: di }) => {
      di.override(subscribeStoresInjectable, () => subscribeStores);
      di.override(reachabilityApiInjectable, () => async (path: string) => {
        requested.push(path);

        if (path === "/apis/apps/v1/daemonsets") {
          return { items: [{ metadata: { name: "kube-flannel-ds", namespace: "kube-flannel" } }] };
        }

        return { items: [] };
      });
    });

    result = await builder.render();
    windowDi = builder.applicationWindow.only.di;
    windowDi
      .inject(namespaceStoreInjectable)
      .items.replace([namespace("prod", { team: "a" }), namespace("dev", { team: "b" })]);
    windowDi.inject(networkPolicyStoreInjectable).items.replace([
      policy("deny-all", { podSelector: {}, policyTypes: ["Ingress"] }),
      policy("web-from-frontend", {
        podSelector: { matchLabels: { app: "web" } },
        policyTypes: ["Ingress"],
        ingress: [{ from: [{ podSelector: { matchLabels: { app: "frontend" } } }], ports: [{ port: 8080 }] }],
      }),
    ]);
  });

  const open = (query?: ReachabilityQuery) => act(() => windowDi.inject(navigateToReachabilityInjectable)(query));

  it("is off at first: it says what it would load, and reads nothing", async () => {
    open();

    await waitFor(() => expect(result.getByTestId("reachability-off")).toBeInTheDocument());
    expect(result.getByTestId("reachability-off")).toHaveTextContent("it never watches Pods");

    const subscribed = subscribeStores.mock.calls.flatMap(([stores]) => stores.map(({ api }) => api.apiBase));

    expect(subscribed.filter((apiBase) => apiBase.includes("networkpolicies"))).toEqual([]);
    expect(requested).toEqual([]);
  });

  describe("when turned on", () => {
    beforeEach(async () => {
      open({ from: "prod:app=frontend", to: "prod:app=web", port: "8080" });
      await waitFor(() => result.getByTestId("reachability-turn-on"));
      act(() => result.getByTestId("reachability-turn-on").click());
      await waitFor(() => expect(result.getByTestId("reachability")).toBeInTheDocument(), { timeout: 3000 });
    });

    it("remembers it in the preferences", () => {
      expect(windowDi.inject(userPreferencesStateInjectable).visualizations).toEqual({
        trafficMap: false,
        reachability: true,
      });
    });

    it("watches the NetworkPolicies in every namespace, and reads the DaemonSets once", async () => {
      expect(subscribeStores).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            api: expect.objectContaining({ apiBase: "/apis/networking.k8s.io/v1/networkpolicies" }),
          }),
        ],
        expect.objectContaining({ followAllNamespaces: true }),
      );
      await waitFor(() =>
        expect(result.getByTestId("reachability-plugin")).toHaveTextContent("flannel: does not enforce"),
      );
      expect(requested.filter((path) => path.includes("daemonsets"))).toHaveLength(1);
      expect(requested.filter((path) => path.endsWith("/pods") && !path.includes("kube-system"))).toEqual([]);
    });

    it("offers its namespace, protocol and endpoint choices in the app's standard select", async () => {
      await waitFor(() => result.getByTestId("reachability-from"));

      const selects = result.baseElement.querySelectorAll(".Select");

      expect(selects.length).toBeGreaterThanOrEqual(6);

      for (const select of selects) {
        expect(select).toHaveClass("theme-dark");
        expect(select).not.toHaveClass("theme-lens");
      }

      expect(result.baseElement.querySelector("select")).toBeNull();
      expect(result.baseElement.querySelector("#reachability-protocol")).toBeInTheDocument();
      expect(result.getByTestId("reachability-namespaces")).toHaveClass("NamespaceSelectFilterParent");
      expect(result.getByTestId("reachability-namespaces")).toHaveTextContent("Namespace");
    });

    it("answers the connection it was opened with, and the rule that allows it", async () => {
      await waitFor(() => expect(result.getByTestId("reachability-answer")).toBeInTheDocument(), { timeout: 3000 });

      expect(result.getByTestId("reachability-verdict")).toHaveTextContent("Allowed");
      expect(result.getByTestId("reachability-ingress")).toHaveTextContent(
        "NetworkPolicy prod/web-from-frontend, ingress rule 1 allows it.",
      );
      expect(result.getByTestId("reachability-answer")).toHaveTextContent(
        "flannel runs in this cluster and does not enforce",
      );
    });

    it("says why a connection is denied", async () => {
      await waitFor(() => result.getByTestId("reachability-answer"), { timeout: 3000 });

      const labels = result.getByTestId("reachability-from-labels") as HTMLInputElement;

      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(labels, "app=batch");
        labels.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => result.getByTestId("reachability-check").click());

      await waitFor(() => expect(result.getByTestId("reachability-verdict")).toHaveTextContent("Denied"));
      expect(result.getByTestId("reachability-ingress")).toHaveTextContent(
        "Denied by default: 2 policies select the destination",
      );
      expect(result.getByTestId("reachability-ingress")).toHaveTextContent("the pod does not have app=frontend");
    });

    it("can be turned off again", async () => {
      act(() => result.getByTestId("reachability-turn-off").click());

      await waitFor(() => expect(result.getByTestId("reachability-off")).toBeInTheDocument());
    });
  });
});
