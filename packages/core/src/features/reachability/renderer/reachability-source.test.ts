/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable } from "mobx";
import { describe, expect, it, vi } from "vitest";
import { ReachabilitySourceImpl } from "./reachability-source.injectable";

import type { KubeApiResource } from "../../../common/rbac";

const store = (apiBase: string, items: unknown[] = []) =>
  ({
    api: { apiBase },
    items: observable.array(items, { deep: false }),
    isLoaded: true,
    failedLoading: false,
    reloadAll: vi.fn(async () => undefined),
  }) as never;

const policyObject = (name: string, namespace?: string) => ({
  getName: () => name,
  getNs: () => namespace,
  spec: { podSelector: {} },
});

const resource = (group: string, version: string, apiName: string, kind: string): KubeApiResource => ({
  group,
  version,
  apiName,
  kind,
  namespaced: true,
});

describe("the reachability source", () => {
  const setUp = (
    known: KubeApiResource[],
    stores: Record<string, unknown>,
    get: (path: string, query?: any) => unknown,
  ) => {
    const subscribeStores = vi.fn(() => () => {});
    const source = new ReachabilitySourceImpl({
      knownResources: () => known,
      getStore: (apiBase) => stores[apiBase] as never,
      networkPolicies: store("/apis/networking.k8s.io/v1/networkpolicies", [policyObject("deny", "prod")]),
      namespaces: store("/api/v1/namespaces"),
      subscribeStores,
      get: vi.fn(async (path, query) => get(path, query)),
    });

    return { source, subscribeStores };
  };

  it("watches the kinds with a store, and lists the others page by page once", async () => {
    const cilium = store("/apis/cilium.io/v2/ciliumnetworkpolicies", [policyObject("api", "prod")]);
    const pages: Record<string, unknown> = {
      "": { items: [{ metadata: { name: "a", namespace: "prod" }, spec: {} }], metadata: { continue: "next" } },
      next: { items: [{ metadata: { name: "b", namespace: "prod" }, spec: {} }], metadata: {} },
    };
    const { source, subscribeStores } = setUp(
      [
        resource("cilium.io", "v2", "ciliumnetworkpolicies", "CiliumNetworkPolicy"),
        resource("projectcalico.org", "v3", "networkpolicies", "NetworkPolicy"),
        resource("policy.networking.k8s.io", "v1alpha2", "clusternetworkpolicies", "ClusterNetworkPolicy"),
      ],
      { "/apis/cilium.io/v2/ciliumnetworkpolicies": cilium },
      (path, query) => (path.endsWith("/networkpolicies") ? pages[query?.continue ?? ""] : { items: [] }),
    );
    const close = source.open();

    await source.whenLoaded(1000);

    expect(subscribeStores).toHaveBeenCalledWith([expect.anything(), cilium], expect.anything());
    expect(source.objects.get().calicoNetworkPolicies?.map(({ metadata }) => metadata.name)).toEqual(["a", "b"]);
    expect(source.objects.get().ciliumNetworkPolicies?.map(({ metadata }) => metadata.name)).toEqual(["api"]);
    expect(source.status.get()).toMatchObject({
      kinds: [
        { kind: "NetworkPolicy", count: 1 },
        { kind: "CiliumNetworkPolicy", apiVersion: "cilium.io/v2", count: 1 },
        { kind: "CalicoNetworkPolicy", apiVersion: "projectcalico.org/v3", count: 2 },
      ],
      notEvaluated: ["ClusterNetworkPolicy"],
      plugin: { enforcement: "unknown" },
    });

    close();

    expect(source.objects.get().calicoNetworkPolicies).toEqual([]);
  });

  it("says when the DaemonSets cannot be read", async () => {
    const { source } = setUp([], {}, () => {
      throw new Error("forbidden");
    });

    source.open();
    await source.whenLoaded(1000);

    expect(source.status.get().plugin?.note).toMatch(/The DaemonSets could not be read/);
  });
});
