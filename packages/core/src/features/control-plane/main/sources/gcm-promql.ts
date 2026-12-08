/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isCloudUnavailable } from "../../../cloud/common/unavailable";
import { isNoCloud } from "../../../cloud/main/cluster-clouds";
import { mapLimited } from "../../../cloud/main/eks/eks-cloud";
import { classifyGcpError } from "../../../cloud/main/gcp/gcp-access";
import { normalizeDimension } from "../../common/dimensions";
import { gkeComponentOf, gkeEnableMetricsCommand, gkeMetricsCost } from "../../providers/gke/common/gke-sources";
import { SeriesCollector } from "./history-series";
import { failedResult } from "./source-runner";

import type { CloudUnavailable } from "../../../cloud/common/unavailable";
import type { NoCloud, VerifiedCloudCluster } from "../../../cloud/main/cluster-clouds";
import type { CatalogId } from "../../common/catalog";
import type { PromqlMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { StoredMetric } from "../engine/series-store";
import type { HistoryRange, HistoryResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

export interface GcmRunnerDependencies {
  readonly cloudFor: (clusterId: string) => Promise<VerifiedCloudCluster | CloudUnavailable | NoCloud>;
}

const retryAfterMs = 5 * 60_000;
const concurrency = 4;

/** What a PromQL query_range answers. */
interface PromqlAnswer {
  readonly status?: string;
  readonly data?: {
    readonly result?: readonly {
      readonly metric?: Readonly<Record<string, string>>;
      readonly values?: readonly (readonly [number, string])[];
    }[];
  };
}

/** A label value inside a PromQL string literal. */
const escapeLabel = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** The query of a mapping for the cluster, with the rate window of the range's step. */
export const fillQuery = (
  mapping: PromqlMapping,
  values: { readonly cluster: string; readonly location: string; readonly stepSeconds: number },
) =>
  mapping.query
    .replaceAll("{{cluster}}", escapeLabel(values.cluster))
    .replaceAll("{{location}}", escapeLabel(values.location))
    .replaceAll("{{window}}", `${Math.max(300, values.stepSeconds)}s`);

/**
 * GKE's control-plane metrics in Cloud Monitoring, through its PromQL API, for the page's time
 * ranges. They are there only for the components the cluster's owner turned on, which the
 * identity check's Cluster resource says; for the others the page shows the command that turns
 * them on and what it costs. Each query is grouped, and billed by the series it returns.
 */
export class GcmSourceRunner implements SourceRunner {
  constructor(
    private readonly source: SourceDefinition,
    private readonly dependencies: GcmRunnerDependencies,
  ) {}

  async run(context: SourceContext): Promise<SourceResult> {
    const now = context.now();

    return failedResult(now, now, { reason: "not-exposed", message: "Cloud Monitoring is read for time ranges only." });
  }

  private unavailableResult(
    range: HistoryRange,
    started: number,
    now: number,
    unavailable: Unavailable,
  ): HistoryResult {
    return { time: now, durationMs: now - started, range, metrics: new Map(), missing: new Map(), unavailable };
  }

  async history(context: SourceContext, range: HistoryRange): Promise<HistoryResult> {
    const started = context.now();
    const cloud = context.clusterId
      ? await this.dependencies.cloudFor(context.clusterId)
      : { reason: "no-credentials" as const, message: "The cluster is not known." };

    if (isNoCloud(cloud)) {
      return this.unavailableResult(range, started, context.now(), {
        reason: "no-credentials",
        message: cloud.message,
      });
    }

    if (isCloudUnavailable(cloud)) {
      return this.unavailableResult(range, started, context.now(), cloud);
    }

    if (cloud.cloud !== "gcp") {
      return this.unavailableResult(range, started, context.now(), {
        reason: "no-credentials",
        message: "Cloud Monitoring needs the Google Cloud credentials of a GKE cluster.",
      });
    }

    const cluster = cloud.identity.clusterName ?? cloud.target.clusterName ?? "";
    const location = cloud.identity.location ?? cloud.target.location ?? "";
    const project = cloud.target.project ?? "";
    const enabled = new Set(cloud.described.monitoringConfig?.componentConfig?.enableComponents ?? []);
    const notEnabled = (component: string): Unavailable => ({
      reason: "not-enabled",
      message: `The cluster's ${component} metrics are not turned on in Cloud Monitoring.`,
      fix: { kind: "command", text: gkeEnableMetricsCommand(cluster, location), cost: gkeMetricsCost },
    });
    const mappings = Object.entries(this.source.mappings) as [CatalogId, PromqlMapping][];
    const missing = new Map<CatalogId, Unavailable>();
    const wanted = mappings.filter(([id]) => {
      const component = gkeComponentOf(id);

      if (!enabled.has(component)) missing.set(id, notEnabled(component));

      return enabled.has(component);
    });

    if (wanted.length === 0) {
      return this.unavailableResult(range, started, context.now(), notEnabled("control-plane"));
    }

    const metrics = new Map<CatalogId, StoredMetric>();
    const base = `https://monitoring.googleapis.com/v1/projects/${encodeURIComponent(project)}/location/global/prometheus/api/v1/query_range`;
    const failures: Unavailable[] = [];

    await mapLimited(wanted, concurrency, async ([id, mapping]) => {
      const params = new URLSearchParams({
        query: fillQuery(mapping, { cluster, location, stepSeconds: range.stepSeconds }),
        start: String(range.startMs / 1000),
        end: String(range.endMs / 1000),
        step: `${range.stepSeconds}s`,
      });

      try {
        const answer = await cloud.gcp.request<PromqlAnswer>(
          "history",
          `${base}?${params}`,
          { method: "GET" },
          {
            estimate: Object.keys(mapping.dimensions ?? {}).length > 0 ? 10 : 1,
            actual: (response) => {
              try {
                return (JSON.parse(new TextDecoder().decode(response.body)) as PromqlAnswer).data?.result?.length;
              } catch {
                return undefined;
              }
            },
          },
        );
        const collector = new SeriesCollector();
        const labels = Object.entries(mapping.dimensions ?? {}) as [string, string][];

        for (const series of answer.data?.result ?? []) {
          const dimensions = Object.fromEntries(
            labels.map(([dimension, label]) => [
              dimension,
              normalizeDimension(dimension, series.metric?.[label] ?? ""),
            ]),
          );

          for (const [seconds, text] of series.values ?? []) {
            collector.add(dimensions, Math.round(seconds * 1000), Number(text));
          }
        }

        if (labels.length > 0) collector.withTotal(mapping.total ?? "sum");

        if (collector.isEmpty()) {
          missing.set(id, { reason: "not-exposed", message: "Cloud Monitoring has no values for this range." });
        } else {
          metrics.set(id, collector.stored());
        }
      } catch (error) {
        const unavailable = classifyGcpError(error, cloud.target, "monitoring.timeSeries.list");

        failures.push(unavailable);
        missing.set(id, unavailable);
      }
    });

    if (metrics.size === 0 && failures.length > 0) {
      const unavailable = failures[0];

      return this.unavailableResult(range, started, context.now(), {
        ...unavailable,
        ...(unavailable.reason === "unreachable" ? { retryAt: context.now() + retryAfterMs } : {}),
      });
    }

    return { time: context.now(), durationMs: context.now() - started, range, metrics, missing };
  }
}
