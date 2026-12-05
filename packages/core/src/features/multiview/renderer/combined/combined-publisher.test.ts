/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Deployment } from "@freelensapp/kube-object";
import { observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CombinedPublisher } from "./combined-publisher";

import type { KubeObject } from "@freelensapp/kube-object";

import type { IObservableArray, IObservableValue } from "mobx";
import type { Mock } from "vitest";

import type { Finding } from "../../../cluster-checks/common/finding";
import type { FromClusterFrame } from "../../common/combined-protocol";
import type { CombinedPublisherDependencies } from "./combined-publisher";

const deployment = (name: string, namespace: string, readyReplicas = 1) =>
  new Deployment({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name,
      namespace,
      uid: `uid-${namespace}-${name}`,
      resourceVersion: String(readyReplicas),
      selfLink: `/apis/apps/v1/namespaces/${namespace}/deployments/${name}`,
      creationTimestamp: "2026-12-01T00:00:00Z",
    },
    spec: { replicas: 2 } as Deployment["spec"],
    status: { readyReplicas } as Deployment["status"],
  });

const finding = (name: string, message: string): Finding => ({
  checkId: "crash-loop",
  severity: "critical",
  kind: "Pod",
  name,
  namespace: "a",
  uid: `uid-${name}`,
  selfLink: `/api/v1/namespaces/a/pods/${name}`,
  message,
});

describe("CombinedPublisher", () => {
  let posted: FromClusterFrame[];
  let items: IObservableArray<KubeObject>;
  let loaded: IObservableValue<boolean>;
  let loading: IObservableValue<boolean>;
  let findingsList: IObservableValue<Finding[]>;
  let subscribe: Mock<CombinedPublisherDependencies["subscribe"]>;
  let unsubscribe: Mock<() => void>;
  let stopChecks: Mock<() => void>;
  let showDetails: Mock<CombinedPublisherDependencies["showDetails"]>;
  let open: Mock<CombinedPublisherDependencies["open"]>;
  let leave: Mock<CombinedPublisherDependencies["leave"]>;
  let publisher: CombinedPublisher;

  const rowsMessages = () => posted.filter((message) => message.type === "freelens:combined:rows");
  const lastRows = () => rowsMessages().at(-1) as Extract<FromClusterFrame, { type: "freelens:combined:rows" }>;

  beforeEach(() => {
    posted = [];
    items = observable.array<KubeObject>([], { deep: false });
    loaded = observable.box(false);
    loading = observable.box(false);
    findingsList = observable.box<Finding[]>([], { deep: false });

    const store = {
      get items() {
        return items;
      },
      get isLoaded() {
        return loaded.get();
      },
      get isLoading() {
        return loading.get();
      },
    };
    unsubscribe = vi.fn();
    subscribe = vi.fn<CombinedPublisherDependencies["subscribe"]>(() => unsubscribe);
    stopChecks = vi.fn();
    showDetails = vi.fn();
    open = vi.fn();
    leave = vi.fn();
    publisher = new CombinedPublisher({
      post: (message) => posted.push(message),
      storeOf: (kind) => (kind === "deployments" ? store : undefined),
      subscribe,
      allNamespaces: () => ["a", "b"],
      namespacesKnown: () => true,
      selectsEveryNamespace: () => false,
      findings: {
        run: () => stopChecks,
        current: () => findingsList.get(),
        isLoaded: () => true,
        titleOf: (checkId) => `Title of ${checkId}`,
      },
      showDetails,
      open,
      leave,
      batchDelayMs: 0,
    });
  });

  it("says hello when it starts and when it is asked to", () => {
    publisher.start();
    publisher.receive({ type: "freelens:combined:ping" });

    expect(posted).toEqual([{ type: "freelens:combined:hello" }, { type: "freelens:combined:hello" }]);
  });

  it("ignores what is not one of its messages", () => {
    publisher.receive({ type: "something-else" });
    publisher.receive("junk");

    expect(posted).toEqual([]);
  });

  it("loads the kind in every namespace, and sends all its rows first, then the namespaces", () => {
    runInAction(() => items.push(deployment("web", "a"), deployment("api", "b")));
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });

    expect(subscribe).toHaveBeenCalledWith("deployments", ["a", "b"], expect.any(Function));
    expect(posted).toContainEqual({ type: "freelens:combined:namespaces", names: ["a", "b"] });
    expect(lastRows()).toMatchObject({
      watchId: 1,
      reset: true,
      removals: [],
      loaded: false,
      upserts: [
        { uid: "uid-a-web", name: "web", namespace: "a", selfLink: "/apis/apps/v1/namespaces/a/deployments/web" },
        { uid: "uid-b-api", name: "api", namespace: "b" },
      ],
    });
  });

  it("then sends only what changed: a replaced object, a removed one, the store having loaded", () => {
    const web = deployment("web", "a");
    const api = deployment("api", "b");

    runInAction(() => items.push(web, api));
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });
    runInAction(() => {
      items.splice(0, 2, deployment("web", "a", 2));
      loaded.set(true);
    });

    expect(lastRows()).toMatchObject({
      reset: false,
      upserts: [{ uid: "uid-a-web", cells: [expect.any(Number), 2, 2, 0, 0, expect.any(String)] }],
      removals: ["uid-b-api"],
      loaded: true,
    });
  });

  it("sends nothing when nothing it sends changed, as when a load makes the same objects anew", () => {
    runInAction(() => items.push(deployment("web", "a")));
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });

    const count = rowsMessages().length;

    runInAction(() => items.replace([...items]));
    runInAction(() => items.replace([deployment("web", "a")]));

    expect(rowsMessages()).toHaveLength(count);
  });

  it("loads every namespace once they are known, and all of them again when one appears", () => {
    const namespaces = observable.array(["a"]);
    const known = observable.box(false);
    const selectsAll = observable.box(false);

    publisher = new CombinedPublisher({
      post: (message) => posted.push(message),
      storeOf: () => ({ items: [], isLoaded: true, isLoading: false }),
      subscribe,
      allNamespaces: () => namespaces,
      namespacesKnown: () => known.get(),
      selectsEveryNamespace: () => selectsAll.get(),
      findings: { run: () => stopChecks, current: () => [], isLoaded: () => true, titleOf: (id) => id },
      showDetails,
      open,
      leave,
      batchDelayMs: 0,
    });
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });

    expect(subscribe).not.toHaveBeenCalled();

    runInAction(() => {
      namespaces.push("b");
      known.set(true);
    });
    runInAction(() => namespaces.push("c"));

    expect(subscribe.mock.calls.map(([, names]) => names)).toEqual([
      ["a", "b"],
      ["a", "b", "c"],
    ]);
    expect(unsubscribe).toHaveBeenCalledOnce();

    // The frame's views select every namespace too: their watch is shared.
    runInAction(() => selectsAll.set(true));

    expect(subscribe.mock.lastCall?.[1]).toBeNull();

    publisher.receive({ type: "freelens:combined:unwatch", watchId: 1 });

    expect(unsubscribe).toHaveBeenCalledTimes(3);
  });

  it("keeps to the namespaces asked for, which it loads", () => {
    runInAction(() => items.push(deployment("web", "a"), deployment("api", "b")));
    publisher.receive({ type: "freelens:combined:watch", watchId: 2, kind: "deployments", namespaces: ["b"] });

    expect(subscribe).toHaveBeenCalledWith("deployments", ["b"], expect.any(Function));
    expect(lastRows().upserts.map(({ name }) => name)).toEqual(["api"]);
  });

  it("stops loading and sending on unwatch", () => {
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });
    publisher.receive({ type: "freelens:combined:unwatch", watchId: 1 });

    const count = posted.length;

    runInAction(() => items.push(deployment("web", "a")));

    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(posted).toHaveLength(count);
  });

  it("says why when the cluster cannot list a kind", () => {
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "pods", namespaces: null });

    expect(lastRows()).toMatchObject({ reset: true, loaded: true, error: "This cluster does not serve this kind." });
  });

  it("passes on a failure to load", () => {
    publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });

    const onLoadFailure = subscribe.mock.calls[0][2];

    onLoadFailure(new Error("forbidden"));

    expect(lastRows()).toMatchObject({ error: "forbidden" });
  });

  describe("after a failure to load", () => {
    const failed = () => {
      publisher.receive({ type: "freelens:combined:watch", watchId: 1, kind: "deployments", namespaces: null });
      subscribe.mock.calls[0][2](new Error("forbidden"));
    };
    const load = (outcome: () => void) => {
      runInAction(() => loading.set(true));
      outcome();
      runInAction(() => {
        loading.set(false);
        loaded.set(true);
      });
    };

    it("clears the failure once the kind loads again", () => {
      failed();
      expect(lastRows().error).toBe("forbidden");

      load(() => {});

      expect(lastRows().error).toBeUndefined();
      expect(lastRows().loaded).toBe(true);

      // and stays clear in the batches that follow
      runInAction(() => items.push(deployment("web", "a")));
      expect(lastRows().error).toBeUndefined();
    });

    it("keeps the failure when the load that follows fails too", () => {
      failed();

      load(() => subscribe.mock.calls[0][2](new Error("still forbidden")));

      expect(lastRows().error).toBe("still forbidden");
    });
  });

  it("runs the checks while their findings are watched, and sends a finding again only when it says something else", () => {
    runInAction(() => findingsList.set([finding("p1", "back-off"), finding("p2", "back-off")]));
    publisher.receive({ type: "freelens:combined:watch", watchId: 3, kind: "findings", namespaces: null });

    expect(lastRows()).toMatchObject({
      reset: true,
      upserts: [
        { uid: "crash-loop/uid-p1", cells: ["critical", "crash-loop", "Title of crash-loop", "Pod", "back-off"] },
        { uid: "crash-loop/uid-p2" },
      ],
    });

    // A run of the checks makes every finding anew
    runInAction(() => findingsList.set([finding("p1", "back-off"), finding("p2", "OOMKilled")]));

    expect(lastRows()).toMatchObject({ reset: false, upserts: [{ uid: "crash-loop/uid-p2" }], removals: [] });

    publisher.receive({ type: "freelens:combined:unwatch", watchId: 3 });

    expect(stopChecks).toHaveBeenCalledOnce();
  });

  it("shows and opens what the root frame asks, in this cluster's frame", () => {
    publisher.receive({ type: "freelens:combined:details", selfLink: "/api/v1/namespaces/a/pods/p1" });
    publisher.receive({ type: "freelens:combined:details", selfLink: null });
    publisher.receive({ type: "freelens:combined:open", path: "/configmaps" });
    publisher.receive({ type: "freelens:combined:leave" });

    expect(showDetails.mock.calls).toEqual([["/api/v1/namespaces/a/pods/p1"], [null]]);
    expect(open).toHaveBeenCalledWith("/configmaps");
    expect(leave).toHaveBeenCalledOnce();
  });
});
