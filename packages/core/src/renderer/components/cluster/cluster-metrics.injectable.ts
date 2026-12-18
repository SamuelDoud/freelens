/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable, lifecycleEnum } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { getTailWindow } from "../../../common/k8s-api/endpoints/metrics.api/get-tail-window";
import requestClusterMetricsByNodeNamesInjectable from "../../../common/k8s-api/endpoints/metrics.api/request-cluster-metrics-by-node-names.injectable";
import { createIncrementalMetrics } from "../resource-metrics/incremental-metrics";
import { metricPartsComputed } from "../resource-metrics/metrics-computed";
import selectedMetricsTimeRangeInjectable from "./overview/selected-metrics-time-range.injectable";
import selectedNodeRoleForMetricsInjectable from "./overview/selected-node-role-for-metrics.injectable";
import { createMetricsTimeRangeKey } from "./overview/time-range-key";

import type { IComputedValue } from "mobx";

import type {
  ClusterMetricData,
  ClusterMetricKey,
} from "../../../common/k8s-api/endpoints/metrics.api/request-cluster-metrics-by-node-names.injectable";
import type { IAsyncComputed } from "../../../common/utils/async-computed";
import type { IncrementalMetrics } from "../resource-metrics/incremental-metrics";

// The series the chart plots over the whole range. Every other metric is read
// at its last point only (the pie charts, the cards and the capacity of the
// chart's axis).
const seriesMetrics: ClusterMetricKey[] = ["cpuUsage", "memoryUsage"];

// The route takes Prometheus for unavailable when every query of a request fails, so the request of a heavy series
// carries a cheap query of its part along, as the request of the last points carries the allocatable capacity.
const cheapCompanionOfSeries: Partial<Record<ClusterMetricKey, ClusterMetricKey>> = {
  cpuUsage: "cpuCapacity",
  memoryUsage: "memoryCapacity",
};

/**
 * The metrics of each resource the overview has a chart and a card of.
 */
export const clusterOverviewResourceMetrics = {
  cpu: ["cpuUsage", "cpuRequests", "cpuLimits", "cpuCapacity", "cpuAllocatableCapacity"],
  memory: ["memoryUsage", "memoryRequests", "memoryLimits", "memoryCapacity", "memoryAllocatableCapacity"],
  pods: ["podUsage", "podCapacity", "podAllocatableCapacity"],
} as const satisfies Record<string, readonly ClusterMetricKey[]>;

export type ClusterOverviewResource = keyof typeof clusterOverviewResourceMetrics;

/**
 * The parts of a refresh, requested apart: one per resource, as each chart and card of the overview is. A part also
 * carries the capacity of its resource, a cheap query, so that a part whose heavy queries all time out is not taken
 * by the metrics route for a Prometheus that is not there.
 */
const parts: readonly (readonly ClusterMetricKey[])[] = Object.values(clusterOverviewResourceMetrics);

export interface ClusterOverviewMetrics extends IAsyncComputed<Partial<ClusterMetricData> | undefined> {
  /**
   * The metrics answered for the time range now selected. A metric whose latest value is of another time range is
   * left out until the refresh answers it, as its points would not fit the axis.
   */
  visible: IComputedValue<Partial<ClusterMetricData>>;

  /**
   * Whether a view of these metrics has to wait for the running refresh: one of them is yet to be answered, and has
   * no value of the selected time range to show meanwhile.
   */
  waitsFor: (keys: readonly ClusterMetricKey[]) => boolean;
}

const clusterOverviewMetricsInjectable = getInjectable({
  id: "cluster-overview-metrics",
  instantiate: (di): ClusterOverviewMetrics => {
    const requestClusterMetricsByNodeNames = di.inject(requestClusterMetricsByNodeNamesInjectable);
    const selectedNodeRoleForMetrics = di.inject(selectedNodeRoleForMetricsInjectable);
    const selectedMetricsTimeRange = di.inject(selectedMetricsTimeRangeInjectable);

    // The series over the range are fetched for the end of it only once the
    // chart has them (see `createIncrementalMetrics`), one fetcher for the
    // series of each part; the node names are part of what they depend on.
    interface IncrementalSeries {
      nodeNames: string[];
      fetcher: IncrementalMetrics<Partial<ClusterMetricData>>;
    }

    const incrementalSeries = new Map<string, IncrementalSeries>();

    const getIncrementalSeries = (keys: ClusterMetricKey[]): IncrementalSeries => {
      const id = keys.join(",");
      const existing = incrementalSeries.get(id);

      if (existing) {
        return existing;
      }

      const created: IncrementalSeries = {
        nodeNames: [],
        fetcher: createIncrementalMetrics<Partial<ClusterMetricData>>({
          request: ({ start, end, range, step, signal }) =>
            requestClusterMetricsByNodeNames(created.nodeNames, { start, end, range, step, signal, metrics: keys }),
        }),
      };

      incrementalSeries.set(id, created);

      return created;
    };

    const requestSeries = async (
      { nodeNames, start, end, range }: { nodeNames: string[]; start: number; end: number; range: number },
      keys: ClusterMetricKey[],
      signal: AbortSignal,
    ): Promise<Partial<ClusterMetricData>> => {
      if (keys.length === 0) {
        return {};
      }

      const entry = getIncrementalSeries(keys);

      entry.nodeNames = nodeNames;

      return entry.fetcher.fetch({
        start,
        end,
        range,
        sliding: selectedMetricsTimeRange.value.get().duration != null,
        key: nodeNames.join("|"),
        signal,
      });
    };

    const metrics = metricPartsComputed({
      // The user's choices: a change of them replaces a refresh that is still running.
      getSelection: () => ({
        role: selectedNodeRoleForMetrics.value.get(),
        timeRange: createMetricsTimeRangeKey(selectedMetricsTimeRange.value.get()),
      }),

      getRequest: () => {
        // The node name filter is built from the nodes alive right now, while
        // the time range can reach days back: on clusters with node churn the
        // samples of the replaced nodes would be filtered out (see #2409).
        // When the cluster has nodes of a single role the selected role covers
        // every node, so the filter is skipped and the query aggregates the
        // whole cluster over the time range. When both roles are present the
        // filter is kept to honour the Master/Worker choice.
        const bothRolesPresent =
          selectedNodeRoleForMetrics.hasMasterNodes.get() && selectedNodeRoleForMetrics.hasWorkerNodes.get();
        // Sorted, so that only a change of the set of names asks again, not one of their order. The node store gives
        // new objects on every change of a node, which leaves the names as they were.
        const nodeNames = bothRolesPresent
          ? selectedNodeRoleForMetrics.nodes
              .get()
              .map((node) => node.getName())
              .sort()
          : [];
        const { start, end, range } = selectedMetricsTimeRange.timestamps.get();

        // No clock of its own: the time range ticks every minute while it can be seen and follows the clock, and a
        // hidden overview or a custom range asks for the same window again only when that changes.
        return { nodeNames, start, end, range };
      },

      parts,

      requestPart: async ({ nodeNames, start, end, range }, keys, signal) => {
        const tail = getTailWindow(start, end);

        if (!tail) {
          return requestClusterMetricsByNodeNames(nodeNames, { start, end, range, signal, metrics: [...keys] });
        }

        // Most of the cost of the overview is in the metrics of the pie charts and the cards, which read the last
        // point: they are asked for the end of the range.
        const seriesKeys = keys.flatMap((key) => {
          const companion = cheapCompanionOfSeries[key];

          return seriesMetrics.includes(key) ? (companion ? [key, companion] : [key]) : [];
        });
        const lastPointKeys = keys.filter((key) => !seriesKeys.includes(key));
        const [series, lastPoints] = await Promise.all([
          requestSeries({ nodeNames, start, end, range }, seriesKeys, signal),
          lastPointKeys.length === 0
            ? {}
            : requestClusterMetricsByNodeNames(nodeNames, {
                start: tail.start,
                end,
                step: tail.step,
                range: end - tail.start,
                signal,
                metrics: lastPointKeys,
              }),
        ]);

        return { ...series, ...lastPoints };
      },
    });

    const visible = computed(() => {
      const timeRange = createMetricsTimeRangeKey(selectedMetricsTimeRange.value.get());

      return Object.fromEntries(
        Object.entries(metrics.value.get() ?? {}).filter(
          ([key]) => metrics.selectionOf(key as ClusterMetricKey)?.timeRange === timeRange,
        ),
      ) as Partial<ClusterMetricData>;
    });

    return {
      ...metrics,
      visible,
      waitsFor: (keys) => {
        const pendingKeys = metrics.pendingKeys.get();
        const shown = visible.get();

        return keys.some((key) => pendingKeys.has(key) && shown[key] === undefined);
      },
    };
  },
  lifecycle: lifecycleEnum.singleton,
});

export default clusterOverviewMetricsInjectable;
