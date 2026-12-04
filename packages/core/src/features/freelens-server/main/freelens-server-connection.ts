/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { reaction, runInAction } from "mobx";
import { hasFeature } from "../common/marker";

import type { Logger } from "@freelensapp/logger";

import type { Cluster } from "../../../common/cluster/cluster";
import type { KubeAuthUpdate } from "../../../common/cluster-types";
import type { FreelensServerMarker, FreelensServerMode, FreelensServerStatus } from "../common/marker";
import type { FreelensServerRoute } from "./freelens-server-route.injectable";

/** What the user's kubeconfig says about how the cluster is reached. */
export interface KubeconfigFacts {
  /** The name of the cluster entry of the user's context, which the overlay replaces. */
  readonly clusterName: string;
  /** The user signs in with a client certificate and nothing else. */
  readonly certificateOnly: boolean;
  /** The kubeconfig can go in a `KUBECONFIG` list. */
  readonly listable: boolean;
}

export interface FreelensServerConnectionDependencies {
  readonly cluster: Cluster;
  readonly logger: Logger;
  readonly route: FreelensServerRoute;
  /** The marker as the cluster has it now, or undefined when there is none. */
  readMarker: () => Promise<FreelensServerMarker | undefined>;
  readKubeconfig: () => Promise<KubeconfigFacts>;
  /** Writes the overlay and resolves with its path. */
  writeOverlay: (clusterName: string, marker: FreelensServerMarker) => Promise<string>;
  /** Resolves when the server answers its health endpoint, rejects with why it does not. */
  probe: (marker: FreelensServerMarker) => Promise<void>;
  /** Restarts the cluster's proxy, which then reads the route again. */
  restartProxy: () => Promise<void>;
  broadcastConnectionUpdate: (update: KubeAuthUpdate) => void;
}

/** How often the server is asked whether it answers while the cluster uses it. */
export const checkIntervalMs = 15_000;
/** How many checks in a row may fail before the cluster goes back to the API server. */
export const failuresBeforeFallback = 2;
/** How often a server that failed is tried again. */
export const retryIntervalMs = 60_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Moves one cluster's traffic to its Freelens server and back.
 *
 * Every connection starts straight to the API server. Once the cluster answers, the marker is read
 * once; when the user chose the server for this cluster and the server answers, the proxy restarts
 * through it, which takes every request of the app, its terminals and their kubectl, helm and AI
 * CLIs along. While on the server, its health is checked: when it fails, the cluster goes back to
 * the API server, the user is told, and the server is tried again every minute.
 */
export class FreelensServerConnection {
  private marker: FreelensServerMarker | undefined;
  private active = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposePreference: (() => void) | undefined;
  /** Transitions run one after the other. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: FreelensServerConnectionDependencies) {}

  private get cluster() {
    return this.dependencies.cluster;
  }

  private setStatus(mode: FreelensServerMode, message?: string) {
    const marker = this.marker;
    const status: FreelensServerStatus | undefined = marker && {
      url: marker.url,
      version: marker.version,
      features: marker.features,
      mode,
      message,
    };

    runInAction(() => this.cluster.freelensServer.set(status));
  }

  private enqueue(transition: () => Promise<void>) {
    const next = this.queue.then(transition).catch((error) => {
      this.dependencies.logger.error(`[FREELENS-SERVER]: ${messageOf(error)}`, { clusterId: this.cluster.id });
    });

    this.queue = next;

    return next;
  }

  /**
   * Called once the cluster answers: reads the marker and moves to the server when the user chose
   * it. Never rejects: whatever fails leaves the cluster on the API server.
   */
  connected(): Promise<void> {
    this.active = true;
    this.disposePreference ??= reaction(
      () => this.cluster.preferences.useFreelensServer === true,
      () => void this.enqueue(() => this.apply()),
    );

    return this.enqueue(async () => {
      try {
        this.marker = await this.dependencies.readMarker();
      } catch (error) {
        this.dependencies.logger.warn(`[FREELENS-SERVER]: could not read the marker: ${messageOf(error)}`);
        this.marker = undefined;
      }

      await this.apply();
    });
  }

  /** Called on disconnect: the next connection starts on the API server again. */
  stop() {
    this.active = false;
    this.disposePreference?.();
    this.disposePreference = undefined;
    this.clearTimer();
    this.dependencies.route.set(undefined);
    this.failures = 0;

    if (this.marker) {
      this.setStatus("legacy");
    }
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Why the cluster cannot use the server although its user chose it. */
  private async unsupported(): Promise<string | undefined> {
    if (this.cluster.preferences.remoteHost?.trim()) {
      return "The Freelens server is not used for a cluster reached through a remote host.";
    }

    const facts = await this.dependencies.readKubeconfig();

    if (!facts.listable) {
      return "The path of this cluster's kubeconfig holds the path list separator, so it cannot be combined with the server's address.";
    }

    if (facts.certificateOnly && !hasFeature(this.marker, "client-certificates")) {
      return "This kubeconfig signs in with a client certificate, which this Freelens server does not accept.";
    }

    return undefined;
  }

  private async apply() {
    this.clearTimer();

    if (!this.active) {
      return;
    }

    const marker = this.marker;

    if (!marker) {
      await this.leaveServer();
      runInAction(() => this.cluster.freelensServer.set(undefined));

      return;
    }

    if (this.cluster.preferences.useFreelensServer !== true) {
      await this.leaveServer();
      this.setStatus("legacy");

      return;
    }

    const reason = await this.unsupported();

    if (reason) {
      await this.leaveServer();
      this.setStatus("legacy", reason);

      return;
    }

    if (this.dependencies.route.overlayPath) {
      this.setStatus("server");
      this.scheduleCheck();

      return;
    }

    await this.enterServer(marker);
  }

  private async enterServer(marker: FreelensServerMarker) {
    try {
      await this.dependencies.probe(marker);
    } catch (error) {
      this.fallBack(`The Freelens server at ${marker.url} does not answer: ${messageOf(error)}`);

      return;
    }

    const { clusterName } = await this.dependencies.readKubeconfig();
    const overlayPath = await this.dependencies.writeOverlay(clusterName, marker);

    this.dependencies.route.set({ overlayPath, rows: hasFeature(marker, "rows") });
    await this.dependencies.restartProxy();
    this.failures = 0;
    this.setStatus("server");
    this.dependencies.broadcastConnectionUpdate({
      level: "info",
      message: `Using the Freelens server at ${marker.url}`,
    });
    this.dependencies.logger.info(`[FREELENS-SERVER]: cluster ${this.cluster.id} uses the server at ${marker.url}`);
    this.scheduleCheck();
  }

  private async leaveServer() {
    if (!this.dependencies.route.overlayPath) {
      return;
    }

    this.dependencies.route.set(undefined);
    await this.dependencies.restartProxy();
    this.dependencies.logger.info(`[FREELENS-SERVER]: cluster ${this.cluster.id} reaches the API server directly`);
  }

  /** Goes back to the API server for now, and tries the server again later. */
  private fallBack(message: string) {
    this.dependencies.logger.warn(`[FREELENS-SERVER]: ${message}`, { clusterId: this.cluster.id });
    this.dependencies.broadcastConnectionUpdate({ level: "warning", message: `${message}. Connecting directly.` });
    this.setStatus("fallback", message);
    this.clearTimer();
    this.timer = setTimeout(() => void this.enqueue(() => this.apply()), retryIntervalMs);
  }

  private scheduleCheck() {
    this.clearTimer();
    this.timer = setTimeout(() => void this.enqueue(() => this.check()), checkIntervalMs);
  }

  /**
   * Called when the cluster did not answer through the server: asks the server at once, and goes
   * back to the API server when it does not answer either. Resolves with whether it went back.
   */
  recover(): Promise<boolean> {
    if (!this.active || !this.dependencies.route.overlayPath) {
      return Promise.resolve(false);
    }

    let recovered = false;

    return this.enqueue(async () => {
      const marker = this.marker;

      if (!marker || !this.dependencies.route.overlayPath) {
        return;
      }

      try {
        await this.dependencies.probe(marker);
      } catch (error) {
        await this.leaveServer();
        this.fallBack(`The Freelens server at ${marker.url} stopped answering: ${messageOf(error)}`);
        recovered = true;
      }
    }).then(() => recovered);
  }

  private async check() {
    const marker = this.marker;

    if (!this.active || !marker || !this.dependencies.route.overlayPath) {
      return;
    }

    try {
      await this.dependencies.probe(marker);
      this.failures = 0;
      this.scheduleCheck();
    } catch (error) {
      this.failures += 1;

      if (this.failures < failuresBeforeFallback) {
        this.scheduleCheck();

        return;
      }

      this.failures = 0;
      await this.leaveServer();
      this.fallBack(`The Freelens server at ${marker.url} stopped answering: ${messageOf(error)}`);
    }
  }
}
