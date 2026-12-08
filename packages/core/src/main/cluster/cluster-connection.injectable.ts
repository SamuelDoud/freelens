/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { disposer, isDefined, isRequestError } from "@freelensapp/utilities";
import { ApiException, type KubeConfig } from "@kubernetes/client-node";
import { getInjectable, lifecycleEnum } from "@ogre-tools/injectable";
import { isEqual } from "es-toolkit";
import { compareStructural, reaction, runInAction } from "mobx";
import loadKubeconfigInjectable from "../../common/cluster/load-kubeconfig.injectable";
import { ClusterMetadataKey, ClusterStatus } from "../../common/cluster-types";
import broadcastMessageInjectable from "../../common/ipc/broadcast-message.injectable";
import { clusterListNamespaceForbiddenChannel } from "../../common/ipc/cluster";
import { replaceObservableObject } from "../../common/utils/replace-observable-object";
import {
  connectionFingerprintMetadataKey,
  duplicateConnectionChannelFor,
  isKnownFingerprint,
} from "../../features/cluster/connection-guard/common/duplicate-connection";
import connectionGuardInjectable from "../../features/cluster/connection-guard/main/connection-guard.injectable";
import { contextIdentity } from "../../features/cluster/connection-guard/main/context-identity";
import requestConnectionFingerprintInjectable from "../../features/cluster/connection-guard/main/request-connection-fingerprint.injectable";
import freelensServerConnectionInjectable from "../../features/freelens-server/main/freelens-server-connection.injectable";
import shellEnvironmentReadyInjectable from "../../features/shell-sync/main/shell-environment-ready.injectable";
import clusterVersionDetectorInjectable from "../cluster-detectors/cluster-version-detector.injectable";
import detectClusterMetadataInjectable from "../cluster-detectors/detect-cluster-metadata.injectable";
import accessibilityCacheInjectable from "./accessibility-cache.injectable";
import { afterClusterActivationInjectionToken } from "./after-cluster-activation";
import broadcastConnectionUpdateInjectable from "./broadcast-connection-update.injectable";
import createAuthorizationApiInjectable from "./create-authorization-api.injectable";
import createCanIInjectable from "./create-can-i.injectable";
import createCoreApiInjectable from "./create-core-api.injectable";
import createRequestGlobalAccessInjectable from "./create-request-global-access.injectable";
import createRequestNamespaceListPermissionsInjectable from "./create-request-namespace-list-permissions.injectable";
import freelensK8sProxyManagerInjectable from "./freelens-k8s-proxy-manager.injectable";
import { getResourcesToShow } from "./get-resources-to-show";
import createListNamespacesInjectable from "./list-namespaces.injectable";
import loadProxyKubeconfigInjectable from "./load-proxy-kubeconfig.injectable";
import prometheusHandlerInjectable from "./prometheus-handler/prometheus-handler.injectable";
import removeProxyKubeconfigInjectable from "./remove-proxy-kubeconfig.injectable";
import requestApiResourcesInjectable from "./request-api-resources.injectable";

import type { Logger } from "@freelensapp/logger";

import type { Cluster } from "../../common/cluster/cluster";
import type { LoadKubeconfig } from "../../common/cluster/load-kubeconfig.injectable";
import type { BroadcastMessage } from "../../common/ipc/broadcast-message.injectable";
import type { KubeApiResource } from "../../common/rbac";
import type { ConnectionGuard } from "../../features/cluster/connection-guard/main/connection-guard.injectable";
import type { RequestConnectionFingerprint } from "../../features/cluster/connection-guard/main/request-connection-fingerprint.injectable";
import type { FreelensServerConnection } from "../../features/freelens-server/main/freelens-server-connection";
import type { DetectClusterMetadata } from "../cluster-detectors/detect-cluster-metadata.injectable";
import type { FallibleOnlyClusterMetadataDetector } from "../cluster-detectors/token";
import type { Accessibility, AccessibilityCache, AccessibilityIdentity } from "./accessibility-cache.injectable";
import type { AfterClusterActivation } from "./after-cluster-activation";
import type { BroadcastConnectionUpdate } from "./broadcast-connection-update.injectable";
import type { CreateAuthorizationApi } from "./create-authorization-api.injectable";
import type { CreateCanI } from "./create-can-i.injectable";
import type { CreateCoreApi } from "./create-core-api.injectable";
import type { CreateRequestGlobalAccess, GlobalAccess } from "./create-request-global-access.injectable";
import type {
  CreateRequestNamespaceListPermissions,
  RequestNamespaceListPermissions,
} from "./create-request-namespace-list-permissions.injectable";
import type { FreelensK8sProxyManager } from "./freelens-k8s-proxy-manager.injectable";
import type { CreateListNamespaces } from "./list-namespaces.injectable";
import type { LoadProxyKubeconfig } from "./load-proxy-kubeconfig.injectable";
import type { ClusterPrometheusHandler } from "./prometheus-handler/prometheus-handler";
import type { RemoveProxyKubeconfig } from "./remove-proxy-kubeconfig.injectable";
import type { RequestApiResources } from "./request-api-resources.injectable";

const lastSeenPrecisionMs = 5 * 60_000;

interface Dependencies {
  readonly logger: Logger;
  /** Settles once the login shell's environment, which credential plugins need, is synced */
  waitForShellEnvironment: () => Promise<void>;
  readonly prometheusHandler: ClusterPrometheusHandler;
  readonly freelensK8sProxyManager: FreelensK8sProxyManager;
  /** Moves the cluster's traffic to its Freelens server, when it has one and the user chose it. */
  readonly freelensServer: Pick<FreelensServerConnection, "connected" | "stop" | "recover">;
  readonly clusterVersionDetector: FallibleOnlyClusterMetadataDetector;
  createCanI: CreateCanI;
  requestApiResources: RequestApiResources;
  createRequestNamespaceListPermissions: CreateRequestNamespaceListPermissions;
  createRequestGlobalAccess: CreateRequestGlobalAccess;
  createAuthorizationApi: CreateAuthorizationApi;
  createCoreApi: CreateCoreApi;
  createListNamespaces: CreateListNamespaces;
  detectClusterMetadata: DetectClusterMetadata;
  broadcastMessage: BroadcastMessage;
  broadcastConnectionUpdate: BroadcastConnectionUpdate;
  loadProxyKubeconfig: LoadProxyKubeconfig;
  removeProxyKubeconfig: RemoveProxyKubeconfig;
  loadKubeconfig: LoadKubeconfig;
  accessibilityCache: AccessibilityCache;
  connectionGuard: ConnectionGuard;
  requestConnectionFingerprint: RequestConnectionFingerprint;
  afterActivation: () => AfterClusterActivation[];
}

/**
 * Automatic refreshes stop after this many consecutive authentication failures,
 * until the user reconnects: exec credential plugins (kubelogin, oidc-login...)
 * may open a browser tab at every attempt, and the 30s refresh timer would
 * otherwise pile up tabs while the user is away.
 */
const maxAutoAuthRetries = 3;

/** Delay before the next automatic attempt after the n-th consecutive failure: 1 min, then 5 min. */
const authBackoffIntervalsMs = [60_000, 300_000];

/**
 * A credential plugin that fails, rather than waits for a login, is retried at the next 30 s tick:
 * it fails as fast as it is asked, and a user whose VPN or login came back should not wait minutes
 * for it. After this many failures in a row it is retried every five minutes, and never paused.
 */
const quickPluginRetries = 20;
const slowPluginRetryMs = 300_000;

/** Opening a window again retries a cluster in backoff at once, but not more often than this. */
const focusRetryMinIntervalMs = 30_000;

/**
 * The proxy reports a credential plugin failure with the client-go wording,
 * e.g. "getting credentials: exec: executable kubelogin failed with exit code 1".
 */
const credentialPluginErrorPatterns = [/getting credentials/i, /exec plugin/i, /credential plugin/i];

function isCredentialPluginError(message: string): boolean {
  return credentialPluginErrorPatterns.some((pattern) => pattern.test(message));
}

/**
 * A request cut by the k8sRequest timeout rejects with the abort reason string
 * ("Operation timed out: ..."), or with an AbortError when aborted without a reason.
 */
function isTimeoutError(error: unknown): boolean {
  if (typeof error === "string") {
    return /timed out|aborted/i.test(error);
  }

  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError" || /timed out/i.test(error.message))
  );
}

export type { ClusterConnection };

/** How long an activation waits for the cluster's answers after the connection check. */
const accessibilityDeadlineMs = 10_000;

class AccessibilityDeadlineError extends Error {}

class ClusterConnection {
  protected readonly eventsDisposer = disposer();

  protected activated = false;

  /**
   * The activation in progress. Concurrent calls join it, or wait for it when
   * forced, so that two of them never restart freelens-k8s-proxy at once.
   */
  private activation: Promise<void> | undefined;

  /** Consecutive authentication failures of the automatic refresh, see maxAutoAuthRetries. */
  private consecutiveAuthFailures = 0;

  /** Timestamp (ms) before which the refresh timer must not try again. */
  private nextRefreshAllowedAt = 0;

  /**
   * Prevents overlapping connection status checks: while a credential plugin
   * waits for an interactive login, no other caller must start another attempt.
   */
  private refreshInFlight: Promise<void> | undefined;

  /**
   * Counts the disconnects. A refresh of the accessibility that started before
   * the latest one belongs to a connection that has ended: its requests fail as
   * the proxy stops, and its results would refill the state the disconnect
   * cleared.
   */
  private disconnects = 0;

  /** Ends the requests of the activation in flight when the cluster is disconnected. */
  private activationAbort: AbortController | undefined;

  constructor(
    private readonly dependencies: Dependencies,
    private readonly cluster: Cluster,
  ) {}

  /** How many times in a row a credential plugin has failed, apart from the authentication failures */
  private consecutivePluginFailures = 0;

  private lastFocusRetryAt = 0;

  private shouldAttemptAutoRefresh(): boolean {
    if (this.consecutiveAuthFailures >= maxAutoAuthRetries) {
      return false;
    }

    return (
      (this.consecutiveAuthFailures === 0 && this.consecutivePluginFailures === 0) ||
      Date.now() >= this.nextRefreshAllowedAt
    );
  }

  /**
   * The user came back to the window: a cluster that waits out a backoff is tried now, at most once
   * in 30 s. A cluster that an authentication failure paused is tried only when its user logs in
   * through a plugin, the case a login in the meantime would have fixed.
   */
  async retryNow(): Promise<void> {
    const inBackoff = this.consecutiveAuthFailures > 0 || this.consecutivePluginFailures > 0;

    if (this.cluster.disconnected.get() || !inBackoff || Date.now() - this.lastFocusRetryAt < focusRetryMinIntervalMs) {
      return;
    }

    if (this.consecutiveAuthFailures >= maxAutoAuthRetries && !(await this.usesExecCredentialPlugin())) {
      return;
    }

    this.lastFocusRetryAt = Date.now();
    await this.refresh();
  }

  /**
   * A credential plugin failed: the next attempt is at the next tick, and the plugin gets no pause.
   * Returns what to tell the user about it.
   */
  private onCredentialPluginFailure(): string {
    this.consecutiveAuthFailures = 0;
    this.consecutivePluginFailures++;

    const waitMs = this.consecutivePluginFailures >= quickPluginRetries ? slowPluginRetryMs : 0;

    this.nextRefreshAllowedAt = Date.now() + waitMs;

    return waitMs > 0 ? `next attempt in ${waitMs / 60_000} min` : "next attempt in 30 s";
  }

  /**
   * Called after broadcasting an authentication failure of the status check:
   * schedules the next automatic attempt, or pauses them at the last retry.
   */
  private onAuthFailure(): void {
    this.consecutivePluginFailures = 0;
    this.consecutiveAuthFailures++;

    const backoffMs =
      authBackoffIntervalsMs[Math.min(this.consecutiveAuthFailures - 1, authBackoffIntervalsMs.length - 1)];

    this.nextRefreshAllowedAt = Date.now() + backoffMs;

    if (this.consecutiveAuthFailures >= maxAutoAuthRetries) {
      this.dependencies.logger.warn(
        `[CLUSTER]: authentication failed ${this.consecutiveAuthFailures} times for "${this.cluster.contextName.get()}", pausing automatic refresh until reconnect`,
      );
      this.dependencies.broadcastConnectionUpdate({
        level: "error",
        message: `Authentication failed ${this.consecutiveAuthFailures} times, automatic reconnection paused: reconnect to try again`,
      });
    } else {
      this.dependencies.logger.warn(
        `[CLUSTER]: authentication failure #${this.consecutiveAuthFailures} for "${this.cluster.contextName.get()}", next automatic attempt in ${backoffMs / 1000}s`,
      );
    }
  }

  private onAuthSuccess(): void {
    if (this.consecutiveAuthFailures + this.consecutivePluginFailures > 0) {
      this.dependencies.logger.info(
        `[CLUSTER]: authentication succeeded after ${this.consecutiveAuthFailures + this.consecutivePluginFailures} consecutive failure(s)`,
        this.cluster.getMeta(),
      );
    }

    this.resetAuthFailureTracking();
  }

  /** Called on reconnect and disconnect, so that a manual action always gets a fresh attempt. */
  private resetAuthFailureTracking(): void {
    this.consecutiveAuthFailures = 0;
    this.consecutivePluginFailures = 0;
    this.nextRefreshAllowedAt = 0;
  }

  /**
   * Whether the user of this cluster authenticates through an exec credential
   * plugin. A timeout of the status check on such a cluster most likely means
   * the plugin is waiting for an interactive login, so it counts as an
   * authentication failure for the backoff instead of a network problem.
   */
  private async usesExecCredentialPlugin(): Promise<boolean> {
    try {
      const kubeConfig = await this.dependencies.loadKubeconfig();
      const context = kubeConfig.getContextObject(this.cluster.contextName.get());
      const user = context ? kubeConfig.getUser(context.user) : null;

      return Boolean(user?.exec);
    } catch (error) {
      this.dependencies.logger.warn(
        `[CLUSTER]: failed to read the kubeconfig user of "${this.cluster.contextName.get()}"`,
        error,
      );

      return false;
    }
  }

  private async onConnectionTimeout(): Promise<ClusterStatus> {
    if (await this.usesExecCredentialPlugin()) {
      this.dependencies.broadcastConnectionUpdate({
        level: "error",
        message: "Connection timed out, the credential plugin may be waiting for an interactive login",
      });
      this.onAuthFailure();
    } else {
      this.dependencies.broadcastConnectionUpdate({
        level: "error",
        message: "Connection timed out",
      });
    }

    return ClusterStatus.Offline;
  }

  private bindEvents() {
    this.dependencies.logger.info(`[CLUSTER]: bind events`, this.cluster.getMeta());
    const refreshTimer = setInterval(() => {
      if (!this.cluster.disconnected.get() && this.shouldAttemptAutoRefresh()) {
        this.refresh();
      }
    }, 30_000); // every 30s
    const refreshMetadataTimer = setInterval(() => {
      if (this.cluster.available.get()) {
        this.refreshAccessibilityAndMetadata();
      }
    }, 900000); // every 15 minutes

    this.eventsDisposer.push(
      reaction(
        () => this.cluster.prometheusPreferences.get(),
        (preferences) => this.dependencies.prometheusHandler.setupPrometheus(preferences),
        { equals: compareStructural },
      ),
      () => clearInterval(refreshTimer),
      () => clearInterval(refreshMetadataTimer),
      reaction(
        () => this.cluster.preferences.defaultNamespace,
        () => this.recreateProxyKubeconfig(),
      ),
    );
  }

  protected async recreateProxyKubeconfig() {
    this.dependencies.logger.info("[CLUSTER]: Recreating proxy kubeconfig");

    try {
      await this.dependencies.removeProxyKubeconfig();
      await this.dependencies.loadProxyKubeconfig();
    } catch (error) {
      this.dependencies.logger.error(`[CLUSTER]: failed to recreate proxy kubeconfig`, error);
    }
  }

  /**
   * @param force force activation
   * @param replaceDuplicate disconnect another connected entry that is the same cluster and user, and connect this one
   */
  activate(force = false, replaceDuplicate = false): Promise<void> {
    if (this.activated && !force) {
      return Promise.resolve();
    }

    const inFlight = this.activation;

    if (inFlight && !force) {
      return inFlight;
    }

    // A forced activation starts only once the one in flight has settled: its
    // reconnect would otherwise restart the proxy the other one waits for.
    const activation = (async () => {
      await inFlight?.catch(() => {});
      await this.runActivation(replaceDuplicate);
    })();
    const clear = () => {
      if (this.activation === activation) {
        this.activation = undefined;
      }
    };

    this.activation = activation;
    activation.then(clear, clear);

    return activation;
  }

  private async runActivation(replaceDuplicate: boolean) {
    const disconnects = this.disconnects;
    const abort = new AbortController();

    this.activationAbort = abort;

    try {
      const connected = await this.activateConnection(replaceDuplicate, abort.signal);

      // A disconnect that came while the activation waited ends it: the entry stays connectable
      if (connected && this.disconnects === disconnects) {
        this.activated = true;
      }
    } finally {
      if (this.activationAbort === abort) {
        this.activationAbort = undefined;
      }
    }
  }

  /** Resolves to whether the connection was activated; it resolves to false rather than throw. */
  private async activateConnection(replaceDuplicate: boolean, signal: AbortSignal) {
    this.dependencies.logger.info(`[CLUSTER]: activate`, this.cluster.getMeta());
    // The proxy and the credential plugins of a kubeconfig are found on the
    // login shell's PATH, which may still be syncing.
    await this.dependencies.waitForShellEnvironment();

    if (!this.eventsDisposer.length) {
      this.bindEvents();
    }

    if (this.cluster.disconnected.get() || !this.cluster.accessible.get()) {
      try {
        this.dependencies.broadcastConnectionUpdate({
          level: "info",
          message: "Starting connection ...",
        });
        // A connection starts on the API server, so that a Freelens server that is down cannot keep
        // the cluster from connecting: it moves to the server once the cluster answers.
        this.dependencies.freelensServer.stop();
        await this.reconnect();
        // A check that began before the proxy restarted saw the old proxy.
        await this.refreshInFlight?.catch(() => {});
      } catch (error) {
        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message: `Failed to start connection: ${error}`,
        });

        return false;
      }
    }

    try {
      this.dependencies.broadcastConnectionUpdate({
        level: "info",
        message: "Refreshing connection status ...",
      });
      await this.refreshConnectionStatus();
    } catch (error) {
      this.dependencies.broadcastConnectionUpdate({
        level: "error",
        message: `Failed to connection status: ${error}`,
      });

      return false;
    }

    if (this.cluster.accessible.get() && (await this.refusesDuplicate(replaceDuplicate, signal))) {
      return false;
    }

    if (this.cluster.accessible.get()) {
      await this.dependencies.freelensServer.connected();

      try {
        this.dependencies.broadcastConnectionUpdate({
          level: "info",
          message: "Refreshing cluster accessibility ...",
        });
        await this.refreshAccessibilityWithin(accessibilityDeadlineMs);
      } catch (error) {
        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message:
            error instanceof AccessibilityDeadlineError ? error.message : `Failed to refresh accessibility: ${error}`,
        });

        return false;
      }
      this.dependencies.broadcastConnectionUpdate({
        level: "info",
        message: "Connected, waiting for view to load ...",
      });

      for (const work of this.dependencies.afterActivation()) {
        work.run(this.cluster).catch((error) => {
          this.dependencies.logger.warn(
            `[CLUSTER]: ${work.id} failed after the activation: ${error}`,
            this.cluster.getMeta(),
          );
        });
      }
    }

    return true;
  }

  /**
   * Two connected entries that reach the same cluster as the same user show the
   * same data twice and double the load on the API server, so only one of them
   * stays connected: the one connected first, whose name the second one's view
   * is told, or the second one when the user chose it, which disconnects the
   * first. The fingerprint is kept with the cluster, for the views to warn
   * before they connect.
   */
  private async refusesDuplicate(replaceDuplicate: boolean, signal: AbortSignal): Promise<boolean> {
    const disconnects = this.disconnects;
    const entry = { clusterId: this.cluster.id, clusterName: this.cluster.name.get() };

    try {
      const kubeConfig = await this.dependencies.loadKubeconfig();
      const proxyConfig = await this.dependencies.loadProxyKubeconfig();
      const fingerprint = await this.dependencies.requestConnectionFingerprint({
        proxyConfig,
        kubeConfig,
        contextName: this.cluster.contextName.get(),
        signal,
      });

      if (this.disconnects !== disconnects) {
        return false;
      }

      if (isKnownFingerprint(fingerprint)) {
        runInAction(() => {
          this.cluster.metadata[connectionFingerprintMetadataKey] = {
            ...fingerprint,
            identity: contextIdentity(kubeConfig, this.cluster.contextName.get()),
          };
        });
      }

      const disconnect = () => this.disconnect();

      if (replaceDuplicate) {
        const replaced = this.dependencies.connectionGuard.replace(entry, fingerprint, disconnect);

        if (replaced) {
          this.dependencies.logger.info(
            `[CLUSTER]: "${entry.clusterName}" replaces the connection "${replaced.clusterName}", the same cluster and user`,
          );
          this.dependencies.broadcastMessage(duplicateConnectionChannelFor(replaced.clusterId), {
            otherClusterId: entry.clusterId,
            otherClusterName: entry.clusterName,
            reason: "replaced",
          });
        }

        return false;
      }

      const other = this.dependencies.connectionGuard.claim(entry, fingerprint, disconnect);

      if (!other) {
        return false;
      }

      this.dependencies.logger.info(
        `[CLUSTER]: "${entry.clusterName}" duplicates the connection "${other.clusterName}"`,
      );
      this.dependencies.broadcastMessage(duplicateConnectionChannelFor(this.cluster.id), {
        otherClusterId: other.clusterId,
        otherClusterName: other.clusterName,
        reason: "refused",
      });
      this.disconnect();

      return true;
    } catch (error) {
      this.dependencies.logger.warn(`[CLUSTER]: the duplicate connection check failed, connecting anyway`, error);

      return false;
    }
  }

  async reconnect() {
    this.dependencies.logger.info(`[CLUSTER]: reconnect`, this.cluster.getMeta());
    this.resetAuthFailureTracking();
    await this.dependencies.freelensK8sProxyManager?.restart();

    runInAction(() => {
      this.cluster.disconnected.set(false);
    });
  }

  disconnect() {
    if (this.cluster.disconnected.get()) {
      // A request through freelens-proxy and a user of the proxy kubeconfig
      // start the proxy whether the cluster is connected or not, so a
      // disconnected cluster can still hold a running one.
      this.dependencies.freelensK8sProxyManager?.stop();

      return this.dependencies.logger.debug("[CLUSTER]: already disconnected", { id: this.cluster.id });
    }

    this.resetAuthFailureTracking();
    this.dependencies.freelensServer.stop();

    runInAction(() => {
      this.dependencies.logger.info(`[CLUSTER]: disconnecting`, { id: this.cluster.id });
      this.eventsDisposer();
      this.dependencies.freelensK8sProxyManager?.stop();
      this.cluster.disconnected.set(true);
      this.cluster.online.set(false);
      this.cluster.accessible.set(false);
      this.cluster.ready.set(false);
      this.activated = false;
      this.disconnects += 1;
      this.activationAbort?.abort();
      this.dependencies.connectionGuard.release(this.cluster.id);
      this.cluster.allowedNamespaces.clear();
      this.cluster.namespaceListForbidden.set(false);
      this.dependencies.logger.info(`[CLUSTER]: disconnected`, { id: this.cluster.id });
    });
  }

  async refresh() {
    this.dependencies.logger.info(`[CLUSTER]: refresh`, this.cluster.getMeta());
    await this.refreshConnectionStatus();
  }

  /**
   * The refresh that an activation waits for. Its requests have their own
   * timeouts, which add up when the cluster stopped answering after the
   * connection check; the activation gives up at the deadline instead, and what
   * the refresh reads after that is dropped.
   */
  private async refreshAccessibilityWithin(deadlineMs: number): Promise<void> {
    const expired = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        expired.abort();
        reject(
          new AccessibilityDeadlineError(
            `The cluster is not reachable: it did not answer within ${Math.round(deadlineMs / 1000)} seconds`,
          ),
        );
      }, deadlineMs);
    });

    try {
      await Promise.race([this.refreshAccessibility(expired.signal), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async refreshAccessibilityAndMetadata() {
    // The access reviews go through the proxy, which answers 503 once the
    // cluster is disconnected. The renderer asks for a refresh when its CRD
    // list changes, which happens as the watches end on a disconnect.
    if (this.cluster.disconnected.get()) {
      return;
    }

    await this.refreshAccessibility();

    if (this.cluster.disconnected.get()) {
      return;
    }

    await this.refreshMetadata();
  }

  async refreshMetadata() {
    this.dependencies.logger.info(`[CLUSTER]: refreshMetadata`, this.cluster.getMeta());
    const metadata = await this.dependencies.detectClusterMetadata(this.cluster);

    runInAction(() => {
      // The fingerprint of the connection is not detected with the rest, and stays.
      const fingerprint = this.cluster.metadata[connectionFingerprintMetadataKey];

      replaceObservableObject(
        this.cluster.metadata,
        fingerprint ? { ...metadata, [connectionFingerprintMetadataKey]: fingerprint } : metadata,
      );
    });
  }

  /** What the cache file holds, as far as this session knows. */
  private savedAccessibility: Accessibility | undefined;

  /** The refresh that runs after the cached answers were applied, see refreshAccessibility(). */
  private accessibilityRefresh: Promise<void> | undefined;

  /**
   * Who the cached answers are for: the context, its user and the server it
   * points at, as the kubeconfig has them now. `undefined` when they cannot
   * be read, which leaves the cache out.
   */
  private async getAccessibilityIdentity(): Promise<AccessibilityIdentity | undefined> {
    try {
      const kubeConfig = await this.dependencies.loadKubeconfig();
      const contextName = this.cluster.contextName.get();
      const context = kubeConfig.getContextObject(contextName);
      const server = context ? kubeConfig.getCluster(context.cluster)?.server : undefined;

      if (!context || !server) {
        return undefined;
      }

      return { contextName, userName: context.user, server };
    } catch {
      return undefined;
    }
  }

  private applyAccessibility(accessibility: Accessibility) {
    runInAction(() => {
      this.cluster.isAdmin.set(accessibility.isAdmin);
      this.cluster.isGlobalWatchEnabled.set(accessibility.isGlobalWatchEnabled);
      this.cluster.isGlobalListEnabled.set(accessibility.isGlobalListEnabled);
      this.cluster.globalListResources.replace(accessibility.globalListResources);
      this.cluster.globalWatchResources.replace(accessibility.globalWatchResources);
      this.cluster.allowedNamespaces.replace(accessibility.allowedNamespaces);
      this.cluster.knownResources.replace(accessibility.knownResources);
      this.cluster.resourcesToShow.replace(accessibility.resourcesToShow);
      this.cluster.namespaceListAccess.set(accessibility.namespaceListAccess);
      this.cluster.namespaceListForbidden.set(accessibility.namespaceListForbidden ?? false);
      this.cluster.ready.set(this.cluster.knownResources.length > 0);
    });
  }

  private currentAccessibility(): Accessibility {
    return {
      isAdmin: this.cluster.isAdmin.get(),
      isGlobalWatchEnabled: this.cluster.isGlobalWatchEnabled.get(),
      isGlobalListEnabled: this.cluster.isGlobalListEnabled.get(),
      globalListResources: [...this.cluster.globalListResources],
      globalWatchResources: [...this.cluster.globalWatchResources],
      allowedNamespaces: [...this.cluster.allowedNamespaces],
      knownResources: [...this.cluster.knownResources],
      resourcesToShow: [...this.cluster.resourcesToShow],
      namespaceListAccess: this.cluster.namespaceListAccess.get(),
      namespaceListForbidden: this.cluster.namespaceListForbidden.get(),
    };
  }

  /**
   * Asks the cluster what it serves and what the user may do. On the first
   * connection after the app starts the answers of the last time, saved on
   * disk for this context, user and server, are applied at once and the cluster
   * is asked in the background: the answers are applied again when they differ.
   * Everywhere else, the call returns once the cluster has answered.
   */
  private async refreshAccessibility(expired?: AbortSignal): Promise<void> {
    this.dependencies.logger.info(`[CLUSTER]: refreshAccessibility`, this.cluster.getMeta());

    // The check that follows a cached start: wait for it, so that callers of
    // this method still return with the cluster's answers applied.
    if (this.accessibilityRefresh) {
      return this.accessibilityRefresh;
    }

    const identity = await this.getAccessibilityIdentity();
    const cached =
      identity && this.cluster.knownResources.length === 0
        ? await this.dependencies.accessibilityCache.read(identity)
        : undefined;

    if (cached && cached.knownResources.length > 0) {
      this.dependencies.logger.info(`[CLUSTER]: using the cached accessibility, refreshing in the background`);
      this.savedAccessibility = cached;
      this.applyAccessibility(cached);

      const refresh = this.fetchAndApplyAccessibility(identity, true)
        .catch((error) => {
          this.dependencies.logger.warn(`[CLUSTER]: failed to refresh the cached accessibility: ${error}`);
          this.dependencies.broadcastConnectionUpdate({
            level: "warning",
            message: `Failed to refresh cluster accessibility: ${error}`,
          });
        })
        .finally(() => {
          if (this.accessibilityRefresh === refresh) {
            this.accessibilityRefresh = undefined;
          }
        });

      this.accessibilityRefresh = refresh;

      return;
    }

    await this.fetchAndApplyAccessibility(identity, false, expired);
  }

  private async fetchAndApplyAccessibility(
    identity: AccessibilityIdentity | undefined,
    inBackground: boolean,
    expired?: AbortSignal,
  ) {
    // A disconnect while the cluster answers ends this refresh: its requests fail as the proxy
    // stops, and its answers would refill the state the disconnect cleared.
    const disconnects = this.disconnects;
    const isCanceled = () => this.disconnects !== disconnects || expired?.aborted === true;
    const proxyConfig = await this.dependencies.loadProxyKubeconfig();
    const fresh = isCanceled() ? undefined : await this.fetchAccessibility(proxyConfig, isCanceled);

    if (!fresh || isCanceled() || (inBackground && this.cluster.disconnected.get())) {
      // The user disconnected while the cluster answered: nothing is shown any more
      this.dependencies.logger.debug(
        `[CLUSTER]: dropped the refresh of a disconnected cluster`,
        this.cluster.getMeta(),
      );

      return;
    }

    const changed = !isEqual(fresh, this.currentAccessibility());

    if (!inBackground || changed) {
      this.applyAccessibility(fresh);
    }

    // The file is rewritten only when the answers differ from what it holds
    if (identity && fresh.knownResources.length > 0 && !isEqual(fresh, this.savedAccessibility)) {
      this.savedAccessibility = fresh;
      await this.dependencies.accessibilityCache.write(identity, fresh);
    }

    this.dependencies.logger.debug(`[CLUSTER]: refreshed accessibility data`, this.cluster.getState());
  }

  private async fetchAccessibility(
    proxyConfig: KubeConfig,
    isCanceled: () => boolean,
  ): Promise<Accessibility | undefined> {
    const api = this.dependencies.createAuthorizationApi(proxyConfig);
    const canI = this.dependencies.createCanI(api, { isCanceled });
    const requestNamespaceListPermissions: RequestNamespaceListPermissions = this.cluster.preferences
      .skipNamespaceAuthorizationCheck
      ? async () => () => true
      : this.dependencies.createRequestNamespaceListPermissions(api, { isCanceled });

    // The permission checks, namespace listing and API discovery are
    // independent API calls: run them in parallel so that the refresh
    // takes as long as the slowest of them instead of their sum. None of
    // them throws (canI resolves to false, requestAllowedNamespaces to the
    // context namespace and requestApiResources to an AsyncResult).
    const [isAdmin, isGlobalWatchEnabled, isGlobalListEnabled, namespaces, knownResources] = await Promise.all([
      canI({
        namespace: "kube-system",
        resource: "*",
        verb: "create",
      }),
      canI({
        verb: "watch",
        resource: "*",
      }),
      canI({
        verb: "list",
        resource: "*",
      }),
      this.requestAllowedNamespaces(proxyConfig),
      (async () => {
        const result = await this.dependencies.requestApiResources(this.cluster, { isCanceled });

        if (result.callWasSuccessful) {
          return result.response;
        }

        if (this.cluster.knownResources.length > 0) {
          this.dependencies.logger.warn(`[CLUSTER]: failed to list KUBE resources, sticking with previous list`);

          return [...this.cluster.knownResources];
        }

        this.dependencies.logger.warn(
          `[CLUSTER]: failed to list KUBE resources for the first time, blocking connection to cluster...`,
        );
        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message: "Failed to list kube API resources, please reconnect...",
        });

        return [];
      })(),
    ]);
    if (isCanceled()) {
      return undefined;
    }

    const { allowedNamespaces, forbidden: namespaceListForbidden } = namespaces;

    // A user who may list and watch every resource in all namespaces needs no answer per
    // resource; any other is asked which resources they may, so that only the others are
    // loaded namespace by namespace.
    const everyResourceGlobally = isGlobalListEnabled && isGlobalWatchEnabled;
    const [{ resourcesToShow, namespaceListAccess }, globalAccess] = await Promise.all([
      // The namespaces not reviewed yet when the cluster disconnects are not reviewed at all.
      this.getResourcesToShow(
        allowedNamespaces,
        knownResources,
        async (namespace) => (isCanceled() ? () => false : requestNamespaceListPermissions(namespace)),
        { everyResourceGlobally },
      ),
      everyResourceGlobally
        ? ({ list: [], watch: [] } satisfies GlobalAccess)
        : this.dependencies.createRequestGlobalAccess(api, canI, { isCanceled })(knownResources),
    ]);

    if (isCanceled()) {
      return undefined;
    }

    return {
      isAdmin,
      isGlobalWatchEnabled,
      isGlobalListEnabled,
      globalListResources: globalAccess.list,
      globalWatchResources: globalAccess.watch,
      allowedNamespaces,
      knownResources,
      resourcesToShow,
      namespaceListAccess,
      namespaceListForbidden,
    };
  }

  refreshConnectionStatus(): Promise<void> {
    // activate(), the refresh timer and the network events all end up here: a
    // check still waiting for a credential plugin must not be doubled. A
    // caller that finds one joins it, so that an activation goes on with the
    // status that check finds instead of the one before it.
    if (this.refreshInFlight) {
      this.dependencies.logger.debug(
        `[CLUSTER]: skipping refresh, previous refresh still in progress`,
        this.cluster.getMeta(),
      );

      return this.refreshInFlight;
    }

    const refresh = (async () => {
      let connectionStatus = await this.getConnectionStatus();

      // A cluster that does not answer through its Freelens server may answer directly: when the
      // server is down, the cluster goes back to the API server before it is called offline.
      if (connectionStatus === ClusterStatus.Offline && (await this.dependencies.freelensServer.recover())) {
        connectionStatus = await this.getConnectionStatus();
      }

      runInAction(() => {
        this.cluster.online.set(connectionStatus > ClusterStatus.Offline);
        this.cluster.accessible.set(connectionStatus == ClusterStatus.AccessGranted);
      });
    })();
    const clear = () => {
      if (this.refreshInFlight === refresh) {
        this.refreshInFlight = undefined;
      }
    };

    this.refreshInFlight = refresh;
    refresh.then(clear, clear);

    return refresh;
  }

  protected async getConnectionStatus(): Promise<ClusterStatus> {
    try {
      const versionData = await this.dependencies.clusterVersionDetector.detect(this.cluster);

      runInAction(() => {
        this.cluster.metadata.version = versionData.value;
        // Last seen only orders the cluster switcher, so a few minutes of
        // precision do: stamping it on every status check rewrote the
        // cluster store and synced it to every window twice a minute.
        const lastSeen = Date.parse(String(this.cluster.metadata[ClusterMetadataKey.LAST_SEEN] ?? ""));

        if (!(Date.now() - lastSeen < lastSeenPrecisionMs)) {
          this.cluster.metadata[ClusterMetadataKey.LAST_SEEN] = new Date().toJSON();
        }
      });

      this.onAuthSuccess();

      return ClusterStatus.AccessGranted;
    } catch (error) {
      this.dependencies.logger.error(`[CLUSTER]: Failed to connect to "${this.cluster.contextName.get()}": ${error}`);

      if (isRequestError(error)) {
        if (error.statusCode) {
          if (error.statusCode >= 400 && error.statusCode < 500) {
            this.dependencies.broadcastConnectionUpdate({
              level: "error",
              message: "Invalid credentials",
            });
            this.onAuthFailure();

            return ClusterStatus.AccessDenied;
          }

          const message = String(error.error || error.message) || String(error);

          if (isCredentialPluginError(message)) {
            this.dependencies.broadcastConnectionUpdate({
              level: "error",
              message: `Failed to fetch credentials: ${message} (${this.onCredentialPluginFailure()})`,
            });

            return ClusterStatus.AccessDenied;
          }

          this.dependencies.broadcastConnectionUpdate({
            level: "error",
            message,
          });

          return ClusterStatus.Offline;
        }

        if (error.failed === true) {
          if (error.timedOut === true) {
            return this.onConnectionTimeout();
          }

          this.dependencies.broadcastConnectionUpdate({
            level: "error",
            message: `Failed to fetch credentials (${this.onCredentialPluginFailure()})`,
          });

          return ClusterStatus.AccessDenied;
        }

        if (isTimeoutError(error)) {
          return this.onConnectionTimeout();
        }

        const message = String(error.error || error.message) || String(error);

        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message,
        });
      } else if (error instanceof Error || typeof error === "string") {
        if (isTimeoutError(error)) {
          return this.onConnectionTimeout();
        }

        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message: `${error}`,
        });
      } else {
        this.dependencies.broadcastConnectionUpdate({
          level: "error",
          message: "Unknown error has occurred",
        });
      }

      return ClusterStatus.Offline;
    }
  }

  protected async requestAllowedNamespaces(
    proxyConfig: KubeConfig,
  ): Promise<{ allowedNamespaces: string[]; forbidden: boolean }> {
    if (this.cluster.accessibleNamespaces.length) {
      return { allowedNamespaces: this.cluster.accessibleNamespaces, forbidden: false };
    }

    try {
      const api = this.dependencies.createCoreApi(proxyConfig);
      const listNamespaces = this.dependencies.createListNamespaces(api);

      return { allowedNamespaces: await listNamespaces(), forbidden: false };
    } catch (error) {
      const ctx = proxyConfig.getContextObject(this.cluster.contextName.get());
      const namespaceList = [ctx?.namespace].filter(isDefined);

      const forbidden = namespaceList.length === 0 && error instanceof ApiException && error.code === 403;

      if (forbidden) {
        const { body } = error as ApiException<unknown>;

        this.dependencies.logger.info("[CLUSTER]: listing namespaces is forbidden, broadcasting", {
          clusterId: this.cluster.id,
          error: body,
        });
        this.dependencies.broadcastMessage(clusterListNamespaceForbiddenChannel, this.cluster.id);
      }

      return { allowedNamespaces: namespaceList, forbidden };
    }
  }

  protected async getResourcesToShow(
    allowedNamespaces: string[],
    knownResources: KubeApiResource[],
    req: RequestNamespaceListPermissions,
    options: { everyResourceGlobally: boolean },
  ) {
    return getResourcesToShow(allowedNamespaces, knownResources, req, options);
  }
}

const clusterConnectionInjectable = getInjectable({
  id: "cluster-connection",
  instantiate: (di, cluster) =>
    new ClusterConnection(
      {
        clusterVersionDetector: di.inject(clusterVersionDetectorInjectable),
        freelensK8sProxyManager: di.inject(freelensK8sProxyManagerInjectable, cluster),
        freelensServer: di.inject(freelensServerConnectionInjectable, cluster),
        logger: di.inject(loggerInjectionToken),
        waitForShellEnvironment: di.inject(shellEnvironmentReadyInjectable).wait,
        prometheusHandler: di.inject(prometheusHandlerInjectable, cluster),
        broadcastConnectionUpdate: di.inject(broadcastConnectionUpdateInjectable, cluster),
        broadcastMessage: di.inject(broadcastMessageInjectable),
        createListNamespaces: di.inject(createListNamespacesInjectable),
        detectClusterMetadata: di.inject(detectClusterMetadataInjectable),
        loadProxyKubeconfig: di.inject(loadProxyKubeconfigInjectable, cluster),
        loadKubeconfig: di.inject(loadKubeconfigInjectable, cluster),
        accessibilityCache: di.inject(accessibilityCacheInjectable, cluster),
        connectionGuard: di.inject(connectionGuardInjectable),
        requestConnectionFingerprint: di.inject(requestConnectionFingerprintInjectable),
        afterActivation: () => di.injectMany(afterClusterActivationInjectionToken),
        removeProxyKubeconfig: di.inject(removeProxyKubeconfigInjectable, cluster),
        requestApiResources: di.inject(requestApiResourcesInjectable),
        createAuthorizationApi: di.inject(createAuthorizationApiInjectable),
        createCoreApi: di.inject(createCoreApiInjectable),
        createCanI: di.inject(createCanIInjectable),
        createRequestNamespaceListPermissions: di.inject(createRequestNamespaceListPermissionsInjectable),
        createRequestGlobalAccess: di.inject(createRequestGlobalAccessInjectable),
      },
      cluster,
    ),
  lifecycle: lifecycleEnum.keyedSingleton({
    getInstanceKey: (di, cluster: Cluster) => cluster.id,
  }),
});

export default clusterConnectionInjectable;
