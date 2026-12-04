/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cluster } from "../../../common/cluster/cluster";
import { checkIntervalMs, FreelensServerConnection, retryIntervalMs } from "./freelens-server-connection";
import { canListKubeconfig, proxyKubeconfig, serverOverlay } from "./server-kubeconfig";

import type { Logger } from "@freelensapp/logger";

import type { Mock } from "vitest";

import type { FreelensServerMarker } from "../common/marker";
import type { KubeconfigFacts } from "./freelens-server-connection";
import type { FreelensServerRoute } from "./freelens-server-route.injectable";

const marker: FreelensServerMarker = {
  url: "https://server.example",
  version: "2.9.0",
  features: ["rows", "timeline"],
  caBundle: "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
};

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), silly: vi.fn() } as unknown as Logger;

const makeRoute = (): FreelensServerRoute => {
  let current: { overlayPath: string; rows: boolean } | undefined;

  return {
    get overlayPath() {
      return current?.overlayPath;
    },
    get rows() {
      return current?.rows ?? false;
    },
    set: (route) => {
      current = route;
    },
  };
};

describe("FreelensServerConnection", () => {
  let cluster: Cluster;
  let route: FreelensServerRoute;
  let probe: Mock<(marker: FreelensServerMarker) => Promise<void>>;
  let restartProxy: Mock<() => Promise<void>>;
  let readMarker: Mock<() => Promise<FreelensServerMarker | undefined>>;
  let facts: KubeconfigFacts;
  let connection: FreelensServerConnection;

  beforeEach(() => {
    vi.useFakeTimers();
    cluster = new Cluster({ id: "c1", contextName: "ctx", kubeConfigPath: "/home/me/.kube/config" });
    route = makeRoute();
    probe = vi.fn(async (_marker: FreelensServerMarker) => {});
    restartProxy = vi.fn(async () => {});
    readMarker = vi.fn(async (): Promise<FreelensServerMarker | undefined> => marker);
    facts = { clusterName: "prod", certificateOnly: false, listable: true };
    connection = new FreelensServerConnection({
      cluster,
      logger,
      route,
      probe,
      restartProxy,
      readMarker,
      readKubeconfig: async () => facts,
      writeOverlay: async (clusterName) => `/data/freelens-server/${clusterName}.kubeconfig`,
      broadcastConnectionUpdate: vi.fn(),
    });
  });

  afterEach(() => {
    connection.stop();
    vi.useRealTimers();
  });

  const choose = (use: boolean | undefined) =>
    runInAction(() => {
      cluster.preferences.useFreelensServer = use;
    });

  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
  };

  it("offers the server but stays on the API server until the user chooses it", async () => {
    await connection.connected();

    expect(cluster.freelensServer.get()).toEqual({
      ...marker,
      caBundle: undefined,
      mode: "legacy",
      message: undefined,
    });
    expect(route.overlayPath).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
    expect(restartProxy).not.toHaveBeenCalled();
  });

  it("knows no server when the cluster has no marker", async () => {
    readMarker.mockResolvedValue(undefined);
    choose(true);
    await connection.connected();

    expect(cluster.freelensServer.get()).toBeUndefined();
    expect(restartProxy).not.toHaveBeenCalled();
  });

  it("moves to the server when chosen, and back when unchosen", async () => {
    choose(true);
    await connection.connected();

    expect(route.overlayPath).toBe("/data/freelens-server/prod.kubeconfig");
    expect(route.rows).toBe(true);
    expect(restartProxy).toHaveBeenCalledTimes(1);
    expect(cluster.freelensServer.get()?.mode).toBe("server");

    choose(false);
    await settle();

    expect(route.overlayPath).toBeUndefined();
    expect(restartProxy).toHaveBeenCalledTimes(2);
    expect(cluster.freelensServer.get()?.mode).toBe("legacy");
  });

  it("moves to the server when the user chooses it while connected", async () => {
    await connection.connected();
    choose(true);
    await settle();

    expect(cluster.freelensServer.get()?.mode).toBe("server");
    expect(restartProxy).toHaveBeenCalledTimes(1);
  });

  it("stays on the API server and tries again later when the server does not answer", async () => {
    probe.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    choose(true);
    await connection.connected();

    expect(route.overlayPath).toBeUndefined();
    expect(restartProxy).not.toHaveBeenCalled();
    expect(cluster.freelensServer.get()).toMatchObject({
      mode: "fallback",
      message: expect.stringContaining("ECONNREFUSED"),
    });

    await vi.advanceTimersByTimeAsync(retryIntervalMs);

    expect(cluster.freelensServer.get()?.mode).toBe("server");
    expect(restartProxy).toHaveBeenCalledTimes(1);
  });

  it("falls back to the API server when the server stops answering, and returns when it answers again", async () => {
    choose(true);
    await connection.connected();
    probe.mockRejectedValue(new Error("timed out"));

    await vi.advanceTimersByTimeAsync(checkIntervalMs);
    expect(cluster.freelensServer.get()?.mode).toBe("server");

    await vi.advanceTimersByTimeAsync(checkIntervalMs);
    expect(cluster.freelensServer.get()?.mode).toBe("fallback");
    expect(route.overlayPath).toBeUndefined();
    expect(restartProxy).toHaveBeenCalledTimes(2);

    probe.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(retryIntervalMs);
    expect(cluster.freelensServer.get()?.mode).toBe("server");
    expect(restartProxy).toHaveBeenCalledTimes(3);
  });

  it("goes back to the API server at once when the cluster stops answering through a dead server", async () => {
    choose(true);
    await connection.connected();
    probe.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(connection.recover()).resolves.toBe(true);
    expect(route.overlayPath).toBeUndefined();
    expect(cluster.freelensServer.get()?.mode).toBe("fallback");
    await expect(connection.recover()).resolves.toBe(false);
  });

  it("stays on a server that answers when the cluster does not", async () => {
    choose(true);
    await connection.connected();

    await expect(connection.recover()).resolves.toBe(false);
    expect(cluster.freelensServer.get()?.mode).toBe("server");
  });

  it("does not use a server that cannot take the user's client certificate", async () => {
    facts = { ...facts, certificateOnly: true };
    choose(true);
    await connection.connected();

    expect(route.overlayPath).toBeUndefined();
    expect(cluster.freelensServer.get()).toMatchObject({
      mode: "legacy",
      message: expect.stringContaining("client certificate"),
    });
  });

  it("does not use the server for a cluster reached through a remote host", async () => {
    runInAction(() => {
      cluster.preferences.remoteHost = "me@devvm";
    });
    choose(true);
    await connection.connected();

    expect(route.overlayPath).toBeUndefined();
    expect(cluster.freelensServer.get()?.message).toContain("remote host");
  });

  it("starts the next connection on the API server", async () => {
    choose(true);
    await connection.connected();
    connection.stop();

    expect(route.overlayPath).toBeUndefined();
    expect(cluster.freelensServer.get()?.mode).toBe("legacy");
  });

  it("never rejects when the marker cannot be read", async () => {
    readMarker.mockRejectedValue(new Error("boom"));
    choose(true);

    await expect(connection.connected()).resolves.toBeUndefined();
    expect(cluster.freelensServer.get()).toBeUndefined();
  });
});

describe("the kubeconfig of a cluster on its server", () => {
  it("replaces only the cluster entry, with the server's address and CA", () => {
    const overlay = serverOverlay("prod", marker);

    expect(overlay).toContain("name: prod");
    expect(overlay).toContain("server: https://server.example");
    expect(overlay).toContain(`certificate-authority-data: ${Buffer.from(`${marker.caBundle}\n`).toString("base64")}`);
    expect(overlay).not.toContain("users");
    expect(overlay).not.toContain("contexts");
  });

  it("puts the overlay first in KUBECONFIG instead of --kubeconfig", () => {
    expect(proxyKubeconfig("/k/config", undefined)).toEqual({
      args: ["proxy", "--kubeconfig", "/k/config"],
      env: { KUBECONFIG: "/k/config" },
    });

    const routed = proxyKubeconfig("/k/config", "/data/o.kubeconfig");

    expect(routed.args).toEqual(["proxy"]);
    expect(routed.env.KUBECONFIG.startsWith("/data/o.kubeconfig")).toBe(true);
    expect(routed.env.KUBECONFIG.endsWith("/k/config")).toBe(true);
    expect(canListKubeconfig("/k/config")).toBe(true);
  });
});
