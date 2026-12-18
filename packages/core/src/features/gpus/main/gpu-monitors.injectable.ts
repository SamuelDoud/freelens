/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import prometheusHandlerInjectable from "../../../main/cluster/prometheus-handler/prometheus-handler.injectable";
import lensFetchInjectable from "../../../main/fetch/lens-fetch.injectable";
import getMetricsInjectable from "../../../main/get-metrics.injectable";
import getClusterByIdInjectable from "../../cluster/storage/common/get-by-id.injectable";
import { clusterFetchFor } from "../../control-plane/main/control-plane-monitors.injectable";
import reduceStreamInjectable from "../../control-plane/main/engine/reduce-stream.injectable";
import { dcgmExporter, gpuExporters } from "../common/exporters";
import { ExporterGpuSource } from "./exporter-source";
import { GpuMonitor } from "./gpu-monitor";
import { PrometheusGpuSource } from "./prometheus-source";

/** A cluster's GPU readings are dropped this long after the last request. */
export const gpuMonitorIdleMs = 10 * 60_000;

const sweepIntervalMs = 60_000;

export interface GpuMonitors {
  /** The cluster's monitor, made on first use; undefined for an unknown or disconnected cluster. */
  get(clusterId: string): GpuMonitor | undefined;
}

/**
 * The GPU monitors of the clusters whose GPU views are open, or that the checks or the AI tool
 * asked. Everything of a cluster goes ten minutes after its last request, and as soon as it
 * disconnects.
 */
const gpuMonitorsInjectable = getInjectable({
  id: "gpu-monitors",
  instantiate: (di): GpuMonitors => {
    const getClusterById = di.inject(getClusterByIdInjectable);
    const lensFetch = di.inject(lensFetchInjectable);
    const getMetrics = di.inject(getMetricsInjectable);
    const reduce = di.inject(reduceStreamInjectable);
    const monitors = new Map<string, GpuMonitor>();
    let sweeper: ReturnType<typeof setInterval> | undefined;

    const drop = (clusterId: string) => {
      monitors.get(clusterId)?.dispose();
      monitors.delete(clusterId);

      if (monitors.size === 0) {
        clearInterval(sweeper);
        sweeper = undefined;
      }
    };

    const sweep = () => {
      const now = Date.now();

      for (const [clusterId, monitor] of monitors) {
        const cluster = getClusterById(clusterId);

        if (!cluster || cluster.disconnected.get() || now - monitor.lastUsedAt > gpuMonitorIdleMs) {
          drop(clusterId);
        }
      }
    };

    return {
      get: (clusterId) => {
        const cluster = getClusterById(clusterId);

        if (!cluster || cluster.disconnected.get()) {
          drop(clusterId);

          return undefined;
        }

        let monitor = monitors.get(clusterId);

        if (!monitor) {
          const prometheusHandler = di.inject(prometheusHandlerInjectable, cluster);
          let path = "";
          const now = () => Date.now();

          monitor = new GpuMonitor({
            now,
            prometheus: new PrometheusGpuSource({
              exporter: dcgmExporter,
              now,
              target: async () => {
                const details = await prometheusHandler.getPrometheusDetails();

                path = details.prometheusPath;

                return { path: details.prometheusPath, ...(details.queryOpts ? { queryOpts: details.queryOpts } : {}) };
              },
              query: (query, endpoint, range) =>
                getMetrics(
                  cluster,
                  path,
                  range ? { query, start: range.start, end: range.end, step: range.step } : { query },
                  undefined,
                  endpoint,
                ),
            }),
            exporters: new ExporterGpuSource({
              exporters: gpuExporters,
              fetch: clusterFetchFor(lensFetch, clusterId),
              reduce,
              now,
            }),
          });
          monitors.set(clusterId, monitor);
          sweeper ??= setInterval(sweep, sweepIntervalMs);
          sweeper.unref?.();
        }

        return monitor;
      },
    };
  },
});

export default gpuMonitorsInjectable;
