/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { reaction, runInAction } from "mobx";
import { hasFeature } from "../common/marker";
import { FreelensServerCertificateError } from "./probe-failure";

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
/** How many probes in a row, one check interval apart, a server that failed must answer before the cluster returns to it. */
export const successesBeforeReturn = 3;
/** How long after a failure a server is tried again for the first time. */
export const retryIntervalMs = 60_000;
/** The longest wait between two tries of a server that keeps failing. */
export const maxRetryIntervalMs = 600_000;
/** A server that stays up this long after the move is counted as healthy again. */
export const stableAfterMs = 300_000;
/** The marker is read again at every this many health checks while on the server. */
export const markerCheckEvery = 4;
/** How many reads in a row must find the marker gone before the cluster leaves the server. */
export const absentReadsBeforeLeave = 2;

/** How long to wait before the next try after this many failed ones: it doubles, up to a cap. */
export const retryDelayMs = (failedAttempts: number) =>
  Math.min(retryIntervalMs * 2 ** Math.min(failedAttempts, 16), maxRetryIntervalMs);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const sameAddress = (a: FreelensServerMarker | undefined, b: FreelensServerMarker | undefined) =>
  a?.url === b?.url && a?.caBundle === b?.caBundle;

/** What reading the marker again found, compared with what the cluster uses. */
type MarkerChange = "same" | "features" | "moved" | "gone" | "error";

/**
 * Moves one cluster's traffic to its Freelens server and back.
 *
 * Every connection starts straight to the API server. Once the cluster answers, the marker is read;
 * when the user chose the server for this cluster and the server answers, the proxy restarts
 * through it, which takes every request of the app, its terminals and their kubectl, helm and AI
 * CLIs along. While on the server, its health is checked, and the marker is read again from time to
 * time to follow a server that moved, rotated its certificate or was removed. When the health check
 * fails the cluster goes back to the API server and the user is told; the server is tried again
 * after a wait that grows while it keeps failing, and the cluster returns to it only once it has
 * answered several times in a row.
 */
export class FreelensServerConnection {
  private marker: FreelensServerMarker | undefined;
  /** The marker the overlay in use was written from. */
  private overlayMarker: FreelensServerMarker | undefined;
  private markerGone = false;
  private absentReads = 0;
  private mode: FreelensServerMode = "legacy";
  private active = false;
  /** Changes on every stop, so that a transition that was waiting for something knows it is out of date. */
  private generation = 0;
  private failures = 0;
  private checks = 0;
  /** Counts the tries that failed since the server last stayed up for a while. */
  private failedAttempts = 0;
  /** After a fallback, until the cluster is on the server again. */
  private returning = false;
  private successes = 0;
  private enteredAt = 0;
  /** The proxy could not be restarted after the route was cleared, so it may still use the server. */
  private proxyStale = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposePreference: (() => void) | undefined;
  /** Transitions run one after the other. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: FreelensServerConnectionDependencies) {}

  private get cluster() {
    return this.dependencies.cluster;
  }

  private get route() {
    return this.dependencies.route;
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

    this.mode = mode;
    runInAction(() => this.cluster.freelensServer.set(status));
  }

  private stale(generation: number) {
    return generation !== this.generation || !this.active;
  }

  private enqueue(transition: (generation: number) => Promise<void>) {
    const generation = this.generation;
    const next = this.queue
      .then(() => (generation === this.generation ? transition(generation) : undefined))
      .catch((error) => {
        this.dependencies.logger.error(`[FREELENS-SERVER]: ${messageOf(error)}`, { clusterId: this.cluster.id });
      });

    this.queue = next;

    return next;
  }

  /**
   * Runs a transition when the timer fires. Whatever the transition does, a cluster that is on the
   * server or is waiting to return to it never ends up without a next try.
   */
  private schedule(delayMs: number, transition: (generation: number) => Promise<void>) {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;

      const generation = this.generation;

      void this.enqueue(transition).then(() => this.ensureScheduled(generation));
    }, delayMs);
  }

  private ensureScheduled(generation: number) {
    if (this.stale(generation) || this.timer) {
      return;
    }

    if (this.mode === "server" && this.route.overlayPath) {
      this.scheduleCheck();
    } else if (this.mode === "fallback") {
      this.scheduleRetry();
    }
  }

  private scheduleCheck() {
    this.schedule(checkIntervalMs, (generation) => this.check(generation));
  }

  private scheduleRetry() {
    this.schedule(retryDelayMs(this.failedAttempts), (generation) => this.retry(generation));
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * Called once the cluster answers: reads the marker and moves to the server when the user chose
   * it. Never rejects: whatever fails leaves the cluster on the API server.
   */
  connected(): Promise<void> {
    this.active = true;
    this.disposePreference ??= reaction(
      () => this.cluster.preferences.useFreelensServer === true,
      () => void this.enqueue((generation) => this.apply(generation)),
    );

    return this.enqueue(async (generation) => {
      this.marker = undefined;
      this.overlayMarker = undefined;
      this.markerGone = false;
      this.absentReads = 0;

      const change = await this.refreshMarker();

      if (this.stale(generation)) {
        return;
      }

      await this.apply(generation);

      if (change === "error" && !this.stale(generation) && !this.timer) {
        this.retryLater();
      }
    });
  }

  /** Called on disconnect: the next connection starts on the API server again. */
  stop() {
    this.active = false;
    this.generation += 1;
    this.mode = "legacy";
    this.disposePreference?.();
    this.disposePreference = undefined;
    this.clearTimer();
    this.route.set(undefined);
    this.failures = 0;
    this.checks = 0;
    this.failedAttempts = 0;
    this.successes = 0;
    this.returning = false;

    if (this.marker) {
      this.setStatus("legacy");
    }
  }

  /**
   * Reads the marker again. A read that fails keeps what the cluster knows, and a marker that is
   * missing counts only when it is missing at several reads in a row.
   */
  private async refreshMarker(): Promise<MarkerChange> {
    let latest: FreelensServerMarker | undefined;

    try {
      latest = await this.dependencies.readMarker();
    } catch (error) {
      this.dependencies.logger.warn(`[FREELENS-SERVER]: could not read the marker: ${messageOf(error)}`, {
        clusterId: this.cluster.id,
      });
      return "error";
    }

    const previous = this.marker;

    if (!latest) {
      if (!previous || this.markerGone) {
        return "same";
      }

      this.absentReads += 1;

      if (this.absentReads < absentReadsBeforeLeave) {
        return "same";
      }

      this.markerGone = true;

      return "gone";
    }

    this.absentReads = 0;
    this.markerGone = false;
    this.marker = latest;

    if (!previous || !sameAddress(previous, latest)) {
      this.successes = 0;

      return "moved";
    }

    const featuresChanged =
      previous.version !== latest.version || previous.features.join(",") !== latest.features.join(",");

    return featuresChanged ? "features" : "same";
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

  private async apply(generation: number) {
    this.clearTimer();

    if (this.stale(generation)) {
      return;
    }

    const marker = this.marker;

    if (!marker) {
      await this.leaveServer();
      runInAction(() => this.cluster.freelensServer.set(undefined));
      this.mode = "legacy";

      return;
    }

    if (this.markerGone) {
      await this.leaveServer();
      this.setStatus("legacy", "This cluster no longer has a Freelens server.");

      return;
    }

    if (this.cluster.preferences.useFreelensServer !== true) {
      await this.leaveServer();
      this.returning = false;
      this.setStatus("legacy");

      return;
    }

    let reason: string | undefined;

    try {
      reason = await this.unsupported();
    } catch (error) {
      this.fallBack(`Could not check the kubeconfig of this cluster: ${messageOf(error)}`);

      return;
    }

    if (this.stale(generation)) {
      return;
    }

    if (reason) {
      await this.leaveServer();
      this.returning = false;
      this.setStatus("legacy", reason);

      return;
    }

    if (this.route.overlayPath) {
      this.setStatus("server");
      this.scheduleCheck();

      return;
    }

    await this.enterServer(generation);
  }

  /**
   * Asks the server whether it answers. A certificate the CA of the marker does not vouch for may
   * mean the marker changed, so it is read again and the new one tried. Resolves with why the server
   * does not answer, or undefined.
   */
  private async probeServer(generation: number): Promise<Error | undefined> {
    let failure = await this.tryProbe();

    if (failure instanceof FreelensServerCertificateError && !this.stale(generation)) {
      const change = await this.refreshMarker();

      if (change === "moved" && !this.stale(generation)) {
        failure = await this.tryProbe();
      }
    }

    return failure;
  }

  private async tryProbe(): Promise<Error | undefined> {
    const marker = this.marker;

    if (!marker) {
      return new Error("the cluster has no marker");
    }

    try {
      await this.dependencies.probe(marker);

      return undefined;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  private async enterServer(generation: number) {
    const failure = await this.probeServer(generation);

    if (this.stale(generation)) {
      return;
    }

    const marker = this.marker;

    if (failure || !marker) {
      this.fallBack(`The Freelens server at ${marker?.url} does not answer: ${messageOf(failure)}`);

      return;
    }

    if (this.returning) {
      this.successes += 1;

      if (this.successes < successesBeforeReturn) {
        this.schedule(checkIntervalMs, (next) => this.apply(next));

        return;
      }
    }

    await this.switchTo(marker, generation);
  }

  /** Points the proxy at the server of this marker, or goes back to the API server when that fails. */
  private async switchTo(marker: FreelensServerMarker, generation: number) {
    try {
      const { clusterName } = await this.dependencies.readKubeconfig();

      if (this.stale(generation)) {
        return;
      }

      const overlayPath = await this.dependencies.writeOverlay(clusterName, marker);

      if (this.stale(generation)) {
        return;
      }

      this.route.set({ overlayPath, rows: hasFeature(marker, "rows") });
      await this.dependencies.restartProxy();
    } catch (error) {
      await this.leaveServer();

      if (!this.stale(generation)) {
        this.fallBack(`Could not switch to the Freelens server: ${messageOf(error)}`);
      }

      return;
    }

    this.overlayMarker = marker;
    this.failures = 0;
    this.checks = 0;
    this.successes = 0;
    this.returning = false;
    this.enteredAt = Date.now();
    this.setStatus("server");

    this.dependencies.broadcastConnectionUpdate({
      level: "info",
      message: `Using the Freelens server at ${marker.url}`,
    });

    this.dependencies.logger.info(`[FREELENS-SERVER]: cluster ${this.cluster.id} uses the server at ${marker.url}`);
    this.scheduleCheck();
  }

  /** Never throws: a proxy that cannot be restarted is restarted at the next try. */
  private async leaveServer() {
    if (!this.route.overlayPath && !this.proxyStale) {
      return;
    }

    const wasRouted = Boolean(this.route.overlayPath);

    this.route.set(undefined);
    this.overlayMarker = undefined;

    try {
      await this.dependencies.restartProxy();
      this.proxyStale = false;

      if (wasRouted) {
        this.dependencies.logger.info(`[FREELENS-SERVER]: cluster ${this.cluster.id} reaches the API server directly`);
      }
    } catch (error) {
      this.proxyStale = true;
      this.dependencies.logger.warn(
        `[FREELENS-SERVER]: could not restart the proxy to reach the API server directly: ${messageOf(error)}`,
        { clusterId: this.cluster.id },
      );
    }
  }

  /** Goes back to the API server for now, and tries the server again later, less often while it keeps failing. */
  private fallBack(message: string) {
    const wasFallingBack = this.mode === "fallback";

    this.dependencies.logger.warn(`[FREELENS-SERVER]: ${message}`, { clusterId: this.cluster.id });

    if (!wasFallingBack) {
      this.dependencies.broadcastConnectionUpdate({ level: "warning", message: `${message}. Connecting directly.` });
    }

    this.returning = true;
    this.successes = 0;
    this.failures = 0;
    this.setStatus("fallback", message);
    this.retryLater();
  }

  /** Waits, then tries again; each failed try makes the next wait longer. */
  private retryLater() {
    this.scheduleRetry();
    this.failedAttempts += 1;
  }

  /** Reads the marker again, then tries the server again. */
  private async retry(generation: number) {
    await this.leaveServer();

    const change = await this.refreshMarker();

    if (this.stale(generation)) {
      return;
    }

    if (!this.marker) {
      if (change === "error") {
        this.retryLater();
      }

      return;
    }

    await this.apply(generation);
  }

  /**
   * Called when the cluster did not answer through the server: asks the server at once, and goes
   * back to the API server when it does not answer either. Resolves with whether it went back.
   */
  recover(): Promise<boolean> {
    if (!this.active || !this.route.overlayPath) {
      return Promise.resolve(false);
    }

    let recovered = false;

    return this.enqueue(async (generation) => {
      const marker = this.marker;

      if (!marker || !this.route.overlayPath) {
        return;
      }

      const failure = await this.probeServer(generation);

      if (!failure || this.stale(generation)) {
        return;
      }

      await this.leaveServer();
      this.fallBack(`The Freelens server at ${marker.url} stopped answering: ${messageOf(failure)}`);
      recovered = true;
    }).then(() => recovered);
  }

  private async check(generation: number) {
    if (this.stale(generation) || !this.marker || !this.route.overlayPath) {
      return;
    }

    this.checks += 1;

    if (this.checks % markerCheckEvery === 0) {
      const change = await this.refreshMarker();

      if (this.stale(generation)) {
        return;
      }

      if (change === "gone") {
        await this.leaveServer();
        this.setStatus("legacy", "This cluster no longer has a Freelens server.");
        this.dependencies.broadcastConnectionUpdate({
          level: "warning",
          message: "This cluster no longer has a Freelens server. Connecting directly.",
        });

        return;
      }

      if (change === "features" && this.route.overlayPath) {
        this.route.set({ overlayPath: this.route.overlayPath, rows: hasFeature(this.marker, "rows") });
        this.setStatus("server");
      }
    }

    const marker = this.marker;
    const failure = await this.probeServer(generation);

    if (this.stale(generation)) {
      return;
    }

    const current = this.marker;
    const moved = !sameAddress(current, this.overlayMarker);

    if (!failure && current) {
      this.failures = 0;

      if (!sameAddress(current, this.overlayMarker)) {
        await this.switchTo(current, generation);

        return;
      }

      if (this.failedAttempts > 0 && Date.now() - this.enteredAt >= stableAfterMs) {
        this.failedAttempts = 0;
      }

      this.scheduleCheck();

      return;
    }

    this.failures += 1;

    if (this.failures < failuresBeforeFallback && !moved) {
      this.scheduleCheck();

      return;
    }

    await this.leaveServer();
    this.fallBack(`The Freelens server at ${marker.url} stopped answering: ${messageOf(failure)}`);
  }
}
