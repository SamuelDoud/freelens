/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject } from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KubeObjectStore } from "../kube-object.store";

import type { KubeApi, KubeApiWatchOptions } from "@freelensapp/kube-api";
import type { KubeJsonApiDataFor } from "@freelensapp/kube-object";

import type { ClusterContext } from "../../../renderer/cluster-frame-context/cluster-frame-context";
import type { KubeApiResourceDescriptor } from "../../rbac";

type WatchOptions = KubeApiWatchOptions<KubeObject, KubeJsonApiDataFor<KubeObject>>;

const namespaces = ["ns1", "ns2", "ns3"];

const objectNamed = (name: string, namespace: string, resourceVersion = "1") =>
  new KubeObject({
    apiVersion: "v1",
    kind: "Foo",
    metadata: {
      name,
      resourceVersion,
      uid: `uid-${namespace}-${name}`,
      namespace,
      selfLink: `/some/self/link/${namespace}/${name}`,
    },
  });

/** A cluster where the user may list and watch the given resources (`group/resource`) in all namespaces at once */
const contextWhere = (
  globalResources: string[],
): ClusterContext & { asked: (KubeApiResourceDescriptor | undefined)[] } => {
  const asked: (KubeApiResourceDescriptor | undefined)[] = [];
  const isGlobal = (resource?: KubeApiResourceDescriptor) => {
    asked.push(resource);

    return resource !== undefined && globalResources.includes(`${resource.group}/${resource.apiName}`);
  };

  return {
    allNamespaces: namespaces,
    contextNamespaces: namespaces,
    hasSelectedAll: true,
    isLoadingAll: (selected) => namespaces.every((namespace) => selected.includes(namespace)),
    isGlobalListEnabled: isGlobal,
    isGlobalWatchEnabled: isGlobal,
    asked,
  };
};

const createStore = (resource: { apiGroup: string; apiResource: string }, context: ClusterContext) => {
  const held = new Map(namespaces.map((namespace) => [namespace, [objectNamed("a", namespace)]]));
  const list = vi.fn(async ({ namespace }: { namespace?: string }) =>
    namespace ? (held.get(namespace) ?? []) : [...held.values()].flat(),
  );
  const watches: WatchOptions[] = [];
  const watch = vi.fn((options: WatchOptions) => {
    watches.push(options);

    return noop;
  });
  const api = {
    ...resource,
    isNamespaced: true,
    apiBase: `/apis/${resource.apiGroup}/v1/${resource.apiResource}`,
    list,
    watch,
    getResourceVersion: () => "1",
    setResourceVersion: noop,
  } as unknown as KubeApi<KubeObject>;
  const store = new KubeObjectStore<KubeObject>(
    { context, logger: { debug: noop, error: noop, info: noop, silly: noop, warn: noop } },
    api,
  );

  return { store, list, watch, watches, held };
};

describe("KubeObjectStore of a user who may list and watch some resources in all namespaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("lists and watches an allowed resource with one request each", async () => {
    const context = contextWhere(["/pods"]);
    const { store, list, watches } = createStore({ apiGroup: "", apiResource: "pods" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(list.mock.calls.map(([options]) => options.namespace).filter(Boolean)).toEqual([]);
    expect(watches.map(({ namespace }) => namespace)).toEqual([""]);
    expect(context.asked).toContainEqual({ group: "", apiName: "pods" });
  });

  it("lists and watches any other resource namespace by namespace", async () => {
    const context = contextWhere(["/pods"]);
    const { store, list, watches } = createStore({ apiGroup: "", apiResource: "secrets" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(list.mock.calls.map(([options]) => options.namespace).sort()).toEqual(namespaces);
    expect(watches.map(({ namespace }) => namespace).sort()).toEqual(namespaces);
  });

  it("names the resource with its group", async () => {
    const context = contextWhere(["apps/deployments"]);
    const { store, watches } = createStore({ apiGroup: "apps", apiResource: "deployments" }, context);

    await store.loadAll({ namespaces });
    store.subscribe();
    await vi.advanceTimersByTimeAsync(0);

    expect(watches.map(({ namespace }) => namespace)).toEqual([""]);
  });
});
