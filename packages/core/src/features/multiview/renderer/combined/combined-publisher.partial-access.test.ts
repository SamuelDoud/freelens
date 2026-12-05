/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Deployment, KubeObject } from "@freelensapp/kube-object";
import { noop } from "@freelensapp/utilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createForbiddenNamespaces } from "../../../../common/k8s-api/forbidden-namespaces";
import { KubeObjectStore } from "../../../../common/k8s-api/kube-object.store";
import { KubeWatchApi } from "../../../../renderer/kube-watch-api/kube-watch-api";
import { CombinedPublisher } from "./combined-publisher";

import type { KubeApi } from "@freelensapp/kube-api";

import type { ClusterContext } from "../../../../renderer/cluster-frame-context/cluster-frame-context";
import type { FromClusterFrame } from "../../common/combined-protocol";

const namespaces = Array.from({ length: 114 }, (_, index) => `ns-${index}`);
const readable = new Set(["ns-0", "ns-1", "ns-2"]);

const objectIn = (namespace: string) =>
  new Deployment({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: "web",
      namespace,
      resourceVersion: "1",
      uid: `uid-${namespace}`,
      selfLink: `/apis/apps/v1/namespaces/${namespace}/deployments/web`,
      creationTimestamp: "2026-12-01T00:00:00Z",
    },
    spec: { replicas: 1 } as Deployment["spec"],
    status: { readyReplicas: 1 } as Deployment["status"],
  });

/** A user who may read 3 of 114 namespaces; the cluster refuses the others with a 403. */
const createEnvironment = ({ knowsWhatItMayList }: { knowsWhatItMayList: boolean }) => {
  const forbiddenNamespaces = createForbiddenNamespaces();
  const lists: string[] = [];
  const context: ClusterContext = {
    allNamespaces: namespaces,
    contextNamespaces: namespaces,
    hasSelectedAll: true,
    isLoadingAll: (given) => namespaces.every((namespace) => given.includes(namespace)),
    isGlobalListEnabled: () => false,
    isGlobalWatchEnabled: () => false,
    mayList: (resource, namespace) =>
      (knowsWhatItMayList ? readable.has(namespace) : true) && forbiddenNamespaces.mayList(resource, namespace),
    noteForbidden: forbiddenNamespaces.note,
  };
  const api = {
    isNamespaced: true,
    apiBase: "/apis/apps/v1/deployments",
    kind: "Deployment",
    apiGroup: "apps",
    apiResource: "deployments",
    objectConstructor: KubeObject,
    list: vi.fn(async ({ namespace = "" }: { namespace?: string }) => {
      lists.push(namespace);

      if (!readable.has(namespace)) {
        throw Object.assign(new Error(`deployments is forbidden in ${namespace}`), { code: 403 });
      }

      return [objectIn(namespace)];
    }),
    watch: vi.fn(() => noop),
    getResourceVersion: () => "1",
    setResourceVersion: noop,
  };
  const store = new KubeObjectStore<KubeObject>(
    { context, logger: { debug: noop, error: noop, info: noop, silly: noop, warn: noop } },
    api as unknown as KubeApi<KubeObject>,
  );
  const kubeWatchApi = new KubeWatchApi({
    clusterContext: context,
    logger: { debug: noop, error: noop, info: noop, silly: noop, warn: noop },
  });
  const posted: FromClusterFrame[] = [];
  const publisher = new CombinedPublisher({
    post: (message) => posted.push(message),
    storeOf: () => store,
    subscribe: (_kind, given, onLoadFailure) =>
      kubeWatchApi.subscribeStores([store], { namespaces: given ? [...given] : undefined, onLoadFailure }),
    allNamespaces: () => namespaces,
    namespacesKnown: () => true,
    selectsEveryNamespace: () => false,
    findings: { run: () => noop, current: () => [], isLoaded: () => true, titleOf: (id) => id },
    showDetails: noop,
    open: noop,
    leave: noop,
    batchDelayMs: 0,
  });

  return { publisher, posted, lists };
};

describe("CombinedPublisher for a user who may read 3 of 114 namespaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("sends the rows of the namespaces it may read, and no failure, when the cluster says what it may list", async () => {
    const { publisher, posted, lists } = createEnvironment({ knowsWhatItMayList: true });

    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });
    await vi.advanceTimersByTimeAsync(1000);

    const rows = posted.filter((message) => message.type === "freelens:combined:rows");
    const last = rows.at(-1) as Extract<FromClusterFrame, { type: "freelens:combined:rows" }>;
    const uids = new Set(
      rows.flatMap((message) => ("upserts" in message ? message.upserts.map((row) => row.uid) : [])),
    );

    expect([...lists].sort()).toEqual(["ns-0", "ns-1", "ns-2"]);
    expect(uids).toEqual(new Set(["uid-ns-0", "uid-ns-1", "uid-ns-2"]));
    expect(last.loaded).toBe(true);
    expect(rows.every((message) => !("error" in message) || message.error === undefined)).toBe(true);
  });

  it("still sends the rows of the namespaces it may read when the cluster does not say what it may list", async () => {
    const { publisher, posted, lists } = createEnvironment({ knowsWhatItMayList: false });

    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });
    await vi.advanceTimersByTimeAsync(1000);

    const rows = posted.filter((message) => message.type === "freelens:combined:rows");
    const uids = new Set(
      rows.flatMap((message) => ("upserts" in message ? message.upserts.map((row) => row.uid) : [])),
    );

    expect(lists).toHaveLength(114);
    expect(uids).toEqual(new Set(["uid-ns-0", "uid-ns-1", "uid-ns-2"]));
  });
});
