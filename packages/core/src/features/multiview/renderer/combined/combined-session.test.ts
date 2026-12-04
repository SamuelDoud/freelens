/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, runInAction } from "mobx";
import { beforeEach, describe, expect, it } from "vitest";
import { CombinedSession } from "./combined-session";

import type { CombinedKindId, CombinedRow, ToClusterFrame } from "../../common/combined-protocol";

const row = (uid: string, namespace = "a"): CombinedRow => ({
  uid,
  name: uid,
  namespace,
  selfLink: `/apis/apps/v1/namespaces/${namespace}/deployments/${uid}`,
  cells: [0, 1, 1, 1, 1, ""],
});

describe("CombinedSession", () => {
  let sent: { clusterId: string; message: ToClusterFrame }[];
  let listener: ((event: { source: unknown; data: unknown }) => void) | undefined;
  let wanted: { kind: CombinedKindId; clusterIds: string[]; namespaces: string[] | null };
  let session: CombinedSession;
  let stop: () => void;
  const windows: Record<string, object> = { alpha: {}, gamma: {} };

  const from = (clusterId: string, data: unknown) => listener?.({ source: windows[clusterId] ?? {}, data });
  const watchesTo = (clusterId: string) =>
    sent.filter((each) => each.clusterId === clusterId && each.message.type === "freelens:combined:watch");
  const lastWatchId = (clusterId: string) => {
    const message = watchesTo(clusterId).at(-1)?.message;

    return message?.type === "freelens:combined:watch" ? message.watchId : -1;
  };
  const rows = (clusterId: string, watchId: number, upserts: CombinedRow[], reset = true) =>
    from(clusterId, { type: "freelens:combined:rows", watchId, reset, upserts, removals: [], loaded: true });

  beforeEach(() => {
    sent = [];
    wanted = observable({ kind: "deployments", clusterIds: ["alpha", "gamma"], namespaces: null });
    session = new CombinedSession({
      frames: {
        post: (clusterId, message) => sent.push({ clusterId, message }),
        clusterIdOf: (source) => Object.keys(windows).find((clusterId) => windows[clusterId] === source),
        listen: (each) => {
          listener = each as typeof listener;

          return () => {
            listener = undefined;
          };
        },
      },
      clusterName: (clusterId) => clusterId.toUpperCase(),
      clusterIds: () => wanted.clusterIds,
      namespaces: () => wanted.namespaces,
      kind: () => wanted.kind,
      publishDelayMs: 0,
    });
    stop = session.start();
  });

  it("asks the frames that loaded already to say hello", () => {
    expect(sent.map(({ clusterId, message }) => [clusterId, message.type])).toEqual([
      ["alpha", "freelens:combined:ping"],
      ["gamma", "freelens:combined:ping"],
    ]);
  });

  it("asks each frame that says hello for the rows of the kind, and merges what they send", async () => {
    from("alpha", { type: "freelens:combined:hello" });
    from("gamma", { type: "freelens:combined:hello" });

    expect(watchesTo("alpha")[0].message).toMatchObject({ kind: "deployments", namespaces: null });

    rows("alpha", lastWatchId("alpha"), [row("web"), row("api")]);
    rows("gamma", lastWatchId("gamma"), [row("web")]);
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(session.rows.items.map((item) => [item.getId(), item.clusterName])).toEqual([
      ["alpha/web", "ALPHA"],
      ["alpha/api", "ALPHA"],
      ["gamma/web", "GAMMA"],
    ]);
  });

  it("asks again when a frame says hello again, as a frame that reloaded does", () => {
    from("alpha", { type: "freelens:combined:hello" });
    from("alpha", { type: "freelens:combined:hello" });

    expect(watchesTo("alpha")).toHaveLength(2);
  });

  it("ignores rows of an earlier watch, and messages of windows that are not frames of its clusters", async () => {
    from("alpha", { type: "freelens:combined:hello" });

    const first = lastWatchId("alpha");

    runInAction(() => {
      wanted.kind = "pods";
    });
    rows("alpha", first, [row("stale")]);
    listener?.({ source: {}, data: { type: "freelens:combined:hello" } });
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(session.rows.items).toEqual([]);
    expect(lastWatchId("alpha")).not.toBe(first);
    expect(watchesTo("alpha").at(-1)?.message).toMatchObject({ kind: "pods" });
  });

  it("stops asking a cluster the Cluster filter leaves out, and drops its rows", async () => {
    from("alpha", { type: "freelens:combined:hello" });
    from("gamma", { type: "freelens:combined:hello" });
    rows("alpha", lastWatchId("alpha"), [row("web")]);
    rows("gamma", lastWatchId("gamma"), [row("web")]);

    runInAction(() => {
      wanted.clusterIds = ["alpha"];
    });
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(sent.at(-1)).toEqual({
      clusterId: "gamma",
      message: { type: "freelens:combined:unwatch", watchId: expect.any(Number) },
    });
    expect(session.rows.items.map((item) => item.getId())).toEqual(["alpha/web"]);
  });

  it("asks for the namespaces selected, and offers the namespaces of every cluster listed", () => {
    from("alpha", { type: "freelens:combined:hello" });
    from("alpha", { type: "freelens:combined:namespaces", names: ["a", "b"] });
    from("gamma", { type: "freelens:combined:namespaces", names: ["b", "c"] });

    expect(session.allNamespaces).toEqual(["a", "b", "c"]);

    runInAction(() => {
      wanted.namespaces = ["b"];
    });

    const watch = watchesTo("alpha").at(-1)?.message;

    expect(watch).toMatchObject({ namespaces: ["b"] });
    // What goes to another frame is cloned, which an observable array cannot be.
    expect(() => structuredClone(watch)).not.toThrow();
  });

  it("stops its watches when it stops", () => {
    from("alpha", { type: "freelens:combined:hello" });
    stop();

    expect(sent.at(-1)).toEqual({
      clusterId: "alpha",
      message: { type: "freelens:combined:unwatch", watchId: lastWatchId("alpha") },
    });
    expect(listener).toBeUndefined();
  });
});
