/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClusterFrameHandler } from "./cluster-frame-handler";

const makeCluster = (id: string) => ({
  id,
  contextName: observable.box("ctx"),
  ready: observable.box(true),
  available: observable.box(true),
  disconnected: observable.box(false),
});

describe("a cluster whose frame is removed when it disconnects", () => {
  let handler: ClusterFrameHandler;
  const clusters = new Map(["a", "b"].map((id) => [id, makeCluster(id)]));

  const frameOf = (id: string) => document.getElementById(`cluster-frame-${id}`) as HTMLIFrameElement | null;
  const setDisconnected = (id: string, value: boolean) => runInAction(() => clusters.get(id)?.disconnected.set(value));

  beforeEach(() => {
    for (const cluster of clusters.values()) {
      runInAction(() => cluster.disconnected.set(false));
    }

    document.body.innerHTML = '<div id="lens-views"></div>';
    handler = new ClusterFrameHandler({
      logger: { info: vi.fn(), warn: vi.fn() } as never,
      getClusterById: ((id: string) => clusters.get(id)) as never,
      emitClusterVisibility: vi.fn(),
      emitShownClusters: vi.fn(),
    });
    handler.initView("a");
    frameOf("a")?.dispatchEvent(new Event("load"));
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("a shown cluster whose frame was removed on disconnect gets a new frame when it connects again, and shows it once loaded", () => {
    handler.setVisibleCluster("a");
    const first = frameOf("a");

    setDisconnected("a", true);
    expect(frameOf("a")).toBeNull();

    setDisconnected("a", false);

    const second = frameOf("a");

    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    second?.dispatchEvent(new Event("load"));
    expect(second?.classList.contains("hidden")).toBe(false);
  });

  it("does not create the frame while the cluster is still disconnected", () => {
    handler.setVisibleCluster("a");

    setDisconnected("a", true);

    expect(frameOf("a")).toBeNull();
    expect(handler.hasLoadedView("a")).toBe(false);
  });

  it("does not give a cluster a frame when it is no longer shown", () => {
    handler.setVisibleCluster("a");

    setDisconnected("a", true);
    handler.setVisibleCluster("b");
    setDisconnected("a", false);

    expect(frameOf("a")).toBeNull();
  });
});
