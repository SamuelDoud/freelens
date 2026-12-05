/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it } from "vitest";
import { columnsOf } from "./combined-columns";
import { combinedKindOf } from "./combined-kinds";
import { CombinedViewModel } from "./combined-view-model";

import type { CombinedRow, ToClusterFrame } from "../../common/combined-protocol";
import type { CombinedFilters } from "./combined-filters.injectable";
import type { CombinedItem } from "./combined-item";

const deploymentRow = (name: string, namespace: string, ready: number, created = 0): CombinedRow => ({
  uid: `${namespace}-${name}`,
  name,
  namespace,
  selfLink: `/apis/apps/v1/namespaces/${namespace}/deployments/${name}`,
  cells: [created, ready, 3, 3, ready, "Available"],
});

describe("CombinedViewModel", () => {
  let sent: { clusterId: string; message: ToClusterFrame }[];
  let listener: ((event: { source: unknown; data: unknown }) => void) | undefined;
  let stored: { kind: string; clusters: string[]; namespaces: string[] };
  let connected: Record<string, boolean>;
  let reachable: Record<string, boolean>;
  let duplicates: Set<string>;
  let model: CombinedViewModel;
  const windows: Record<string, object> = { alpha: {}, beta: {}, gamma: {} };
  const names: Record<string, string> = { alpha: "alpha", beta: "beta", gamma: "gamma (viewer)" };

  const send = (clusterId: string, data: unknown) => listener?.({ source: windows[clusterId], data });
  const load = async (clusterId: string, upserts: CombinedRow[]) => {
    send(clusterId, { type: "freelens:combined:hello" });

    const watch = sent
      .filter((each) => each.clusterId === clusterId && each.message.type === "freelens:combined:watch")
      .at(-1)?.message as Extract<ToClusterFrame, { type: "freelens:combined:watch" }>;

    send(clusterId, {
      type: "freelens:combined:rows",
      watchId: watch.watchId,
      reset: true,
      upserts,
      removals: [],
      loaded: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  const sortBy = (column: string, items: CombinedItem[]) => {
    const sorting = columnsOf(combinedKindOf("deployments")).sorting[column]!;

    return [...items].sort((a, b) => {
      const [left, right] = [sorting(a), sorting(b)] as [string | number, string | number];

      return left < right ? -1 : left > right ? 1 : 0;
    });
  };

  beforeEach(() => {
    sent = [];
    stored = observable({ kind: "deployments", clusters: [], namespaces: [] });
    connected = observable({ alpha: true, beta: true, gamma: true });
    reachable = observable({ alpha: true, beta: true, gamma: true });
    duplicates = observable.set<string>();

    const filters: CombinedFilters = {
      kind: () => stored.kind as "deployments",
      setKind: (kind) => runInAction(() => (stored.kind = kind)),
      clusters: { get: () => stored.clusters, set: (values) => runInAction(() => (stored.clusters = values)) },
      namespaces: { get: () => stored.namespaces, set: (values) => runInAction(() => (stored.namespaces = values)) },
    };

    model = new CombinedViewModel({
      frames: {
        post: (clusterId, message) => sent.push({ clusterId, message }),
        clusterIdOf: (source) => Object.keys(windows).find((clusterId) => windows[clusterId] === source),
        listen: (each) => {
          listener = each as typeof listener;

          return () => {};
        },
      },
      filters,
      clusterIds: () => ["alpha", "beta", "gamma"],
      clusterName: (clusterId) => names[clusterId],
      isConnected: (clusterId) => connected[clusterId],
      isReachable: (clusterId) => reachable[clusterId],
      duplicates: () => duplicates,
      isSelectionModifierKey: () => false,
    });
    model.start();
  });

  it("merges the rows of the clusters, each with its cluster", async () => {
    await load("alpha", [deploymentRow("web", "shop", 3)]);
    await load("gamma", [deploymentRow("web", "shop", 1)]);

    expect(model.items.map((item) => [item.getName(), item.clusterName, item.getNs()])).toEqual([
      ["web", "alpha", "shop"],
      ["web", "gamma (viewer)", "shop"],
    ]);
  });

  it("sorts and searches by the Cluster column", async () => {
    await load("gamma", [deploymentRow("api", "shop", 1)]);
    await load("alpha", [deploymentRow("web", "shop", 3)]);

    expect(sortBy("cluster", model.items).map((item) => item.clusterName)).toEqual(["alpha", "gamma (viewer)"]);
    expect(columnsOf(combinedKindOf("deployments")).search[0](model.items[0])).toContain("gamma (viewer)");
  });

  it("keeps to the clusters the Cluster filter selects, as the namespace filter does", async () => {
    await load("alpha", [deploymentRow("web", "shop", 3)]);
    await load("gamma", [deploymentRow("web", "shop", 1)]);

    model.clusterFilter.onChange([], {
      action: "select-option",
      option: { value: "gamma", label: "gamma", id: "gamma" },
    } as never);

    expect(stored.clusters).toEqual(["gamma"]);
    expect(model.items.map((item) => item.clusterId)).toEqual(["gamma"]);
    expect(model.clusterFilter.isOptionSelected({ value: "gamma", label: "", id: "gamma" })).toBe(true);
  });

  it("keeps to the namespaces the Namespace filter selects, across the clusters", async () => {
    send("alpha", { type: "freelens:combined:namespaces", names: ["shop", "ops"] });
    await load("alpha", [deploymentRow("web", "shop", 3), deploymentRow("prom", "ops", 1)]);

    model.namespaces.selectSingle("ops");

    expect(model.items.map((item) => item.getName())).toEqual(["prom"]);
    expect(sent.at(-1)?.message).toMatchObject({ type: "freelens:combined:watch", namespaces: ["ops"] });
  });

  it("lists no cluster that is disconnected, or the duplicate of another", async () => {
    await load("alpha", [deploymentRow("web", "shop", 3)]);
    await load("beta", [deploymentRow("web", "shop", 3)]);

    runInAction(() => duplicates.add("beta"));

    expect(model.listedClusterIds).toEqual(["alpha", "gamma"]);
    expect(model.items.map((item) => item.clusterId)).toEqual(["alpha"]);

    runInAction(() => (connected.alpha = false));

    expect(model.listedClusterIds).toEqual(["gamma"]);
  });

  it("opens a row's details in the frame of its own cluster, and closes them in the other's when another cluster's row opens", async () => {
    await load("alpha", [deploymentRow("web", "shop", 3)]);
    await load("gamma", [deploymentRow("web", "shop", 1)]);

    const [alphaWeb, gammaWeb] = model.items;

    model.showDetails(alphaWeb);

    expect(sent.at(-1)).toEqual({
      clusterId: "alpha",
      message: { type: "freelens:combined:details", selfLink: "/apis/apps/v1/namespaces/shop/deployments/web" },
    });
    expect(model.pane).toMatchObject({ kind: "details", clusterId: "alpha", itemId: "alpha/shop-web" });

    model.showDetails(gammaWeb);

    expect(sent.slice(-2)).toEqual([
      { clusterId: "alpha", message: { type: "freelens:combined:details", selfLink: null } },
      {
        clusterId: "gamma",
        message: { type: "freelens:combined:details", selfLink: "/apis/apps/v1/namespaces/shop/deployments/web" },
      },
    ]);

    model.closePane();

    expect(sent.at(-1)).toEqual({ clusterId: "gamma", message: { type: "freelens:combined:details", selfLink: null } });
    expect(model.pane).toBeUndefined();
  });

  it("opens a cluster's own view for what the list does not show", () => {
    model.openCluster("gamma", "/configmaps");

    expect(sent.at(-1)).toEqual({
      clusterId: "gamma",
      message: { type: "freelens:combined:open", path: "/configmaps" },
    });
    expect(model.pane).toEqual({ kind: "cluster", clusterId: "gamma" });
  });

  describe("the state of each cluster, as its chip tells it", () => {
    it("counts the rows of a cluster that has loaded", async () => {
      await load("alpha", [deploymentRow("web", "shop", 3), deploymentRow("api", "shop", 3)]);

      expect(model.chipOf("alpha")).toMatchObject({ label: "2", muted: false, canConnect: false });
    });

    it("says a connected cluster that does not answer is connecting, not that it has no rows", async () => {
      runInAction(() => (reachable.beta = false));
      send("beta", { type: "freelens:combined:hello" });

      expect(model.chipOf("beta")).toMatchObject({ label: "connecting…", muted: true, canConnect: false });
    });

    it("says a disconnected cluster is, and offers to connect it", () => {
      runInAction(() => (connected.beta = false));

      expect(model.chipOf("beta")).toMatchObject({ label: "disconnected", muted: true, canConnect: true });
    });

    it("says a cluster is a duplicate, and a cluster that failed to load why", async () => {
      runInAction(() => duplicates.add("beta"));

      expect(model.chipOf("beta")).toMatchObject({ label: "same as another", canConnect: false });

      send("gamma", { type: "freelens:combined:hello" });
      const watch = sent.filter((each) => each.clusterId === "gamma").at(-1)?.message as Extract<
        ToClusterFrame,
        { type: "freelens:combined:watch" }
      >;

      send("gamma", {
        type: "freelens:combined:rows",
        watchId: watch.watchId,
        reset: true,
        upserts: [],
        removals: [],
        loaded: true,
        error: "forbidden",
      });

      expect(model.chipOf("gamma")).toMatchObject({ label: "forbidden", failed: true });
    });
  });
});
