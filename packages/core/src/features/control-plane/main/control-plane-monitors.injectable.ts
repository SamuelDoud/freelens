/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import lensFetchInjectable from "../../../main/fetch/lens-fetch.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import detectControlPlaneProviderInjectable from "./detect-provider.injectable";
import { ControlPlaneMonitor } from "./engine/monitor";
import reduceStreamInjectable from "./engine/reduce-stream.injectable";
import { sourceRunnerFactoryInjectionToken } from "./sources/source-runner";

import type { LensFetch } from "../../../main/fetch/lens-fetch.injectable";
import type { ClusterFetch } from "./sources/source-runner";

/** Buffers are dropped this long after the page and the AI tool last used them. */
export const monitorIdleMs = 10 * 60_000;

const sweepIntervalMs = 60_000;

export const clusterFetchFor =
  (lensFetch: LensFetch, clusterId: string): ClusterFetch =>
  (path, { accept, signal, timeoutMs } = {}) => {
    const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined].filter(
      (candidate): candidate is AbortSignal => candidate !== undefined,
    );

    return lensFetch(`/${clusterId}${path}`, {
      method: "GET",
      ...(accept ? { headers: { Accept: accept } } : {}),
      ...(signals.length > 0 ? { signal: AbortSignal.any(signals) } : {}),
    });
  };

export interface ControlPlaneMonitors {
  /** The cluster's monitor, made on first use; undefined for an unknown or disconnected cluster. */
  get(clusterId: string): Promise<ControlPlaneMonitor | undefined>;
  /** The monitor only if it exists: the background probe must not make one. */
  existing(clusterId: string): ControlPlaneMonitor | undefined;
}

/**
 * The live monitors of the clusters whose page is open or was asked by the AI tool. Everything of
 * a cluster is dropped ten minutes after its last use, and as soon as it disconnects.
 */
const controlPlaneMonitorsInjectable = getInjectable({
  id: "control-plane-monitors",
  instantiate: (di): ControlPlaneMonitors => {
    const logger = di.inject(loggerInjectionToken);
    const getClusterById = di.inject(getClusterByIdInjectable);
    const detect = di.inject(detectControlPlaneProviderInjectable);
    const lensFetch = di.inject(lensFetchInjectable);
    const reduce = di.inject(reduceStreamInjectable);
    const runnerFactories = di.injectMany(sourceRunnerFactoryInjectionToken);
    const monitors = new Map<string, Promise<ControlPlaneMonitor>>();
    const ready = new Map<string, ControlPlaneMonitor>();
    let sweeper: ReturnType<typeof setInterval> | undefined;

    const drop = (clusterId: string) => {
      ready.get(clusterId)?.dispose();
      ready.delete(clusterId);
      monitors.delete(clusterId);

      if (monitors.size === 0) {
        clearInterval(sweeper);
        sweeper = undefined;
      }
    };

    const sweep = () => {
      const now = Date.now();

      for (const [clusterId, monitor] of ready) {
        const cluster = getClusterById(clusterId);
        const idle = !monitor.isSampling() && now - monitor.lastUsedAt > monitorIdleMs;

        if (!cluster || cluster.disconnected.get() || idle) {
          drop(clusterId);
        }
      }
    };

    return {
      existing: (clusterId) => ready.get(clusterId),
      get: async (clusterId) => {
        const cluster = getClusterById(clusterId);

        if (!cluster || cluster.disconnected.get()) {
          drop(clusterId);

          return undefined;
        }

        let monitor = monitors.get(clusterId);

        if (!monitor) {
          monitor = detect(cluster).then((selection) => {
            logger.info(`[CONTROL-PLANE]: ${clusterId} uses the ${selection.provider.id} provider`, {
              confidence: selection.detection.confidence,
              signals: selection.detection.signals.map(({ kind }) => kind),
            });

            const created = new ControlPlaneMonitor({
              clusterId,
              selection,
              fetch: clusterFetchFor(lensFetch, clusterId),
              reduce,
              runnerFactories,
              now: () => Date.now(),
              onDeprecated: (family) =>
                logger.info(`[CONTROL-PLANE]: ${clusterId} serves the deprecated metric family ${family}`),
            });

            ready.set(clusterId, created);

            return created;
          });
          monitor.catch(() => monitors.delete(clusterId));
          monitors.set(clusterId, monitor);
          sweeper ??= setInterval(sweep, sweepIntervalMs);
          sweeper.unref?.();
        }

        return monitor;
      },
    };
  },
});

export default controlPlaneMonitorsInjectable;
