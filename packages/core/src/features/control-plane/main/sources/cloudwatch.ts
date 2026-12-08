/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isCloudUnavailable } from "../../../cloud/common/unavailable";
import { classifyAwsError } from "../../../cloud/main/aws/aws-errors";
import { isNoCloud } from "../../../cloud/main/cluster-clouds";
import { SeriesCollector } from "./history-series";
import { failedResult } from "./source-runner";

import type { CloudUnavailable } from "../../../cloud/common/unavailable";
import type { NoCloud, VerifiedCloudCluster } from "../../../cloud/main/cluster-clouds";
import type { CatalogId } from "../../common/catalog";
import type { CloudWatchMapping, SourceDefinition, Unavailable } from "../../common/provider";
import type { StoredMetric } from "../engine/series-store";
import type { HistoryRange, HistoryResult, SourceContext, SourceResult, SourceRunner } from "./source-runner";

type CloudWatchModule = typeof import("@aws-sdk/client-cloudwatch");

export const loadCloudWatch = (): Promise<CloudWatchModule> => import("@aws-sdk/client-cloudwatch");

export interface CloudWatchRunnerDependencies {
  /** The cluster's cloud with its identity proven, for the history feature. */
  readonly cloudFor: (clusterId: string) => Promise<VerifiedCloudCluster | CloudUnavailable | NoCloud>;
  readonly loadCloudWatch?: () => Promise<CloudWatchModule>;
}

/** A failed read is tried again after this long, as long as the page asks for the range. */
const retryAfterMs = 5 * 60_000;
/** Pages of ListMetrics and GetMetricData read at most: the namespace of one cluster is a few dozen metrics. */
const maxPages = 5;

const minorOf = (version: string | undefined) => {
  const match = /^v?(\d+)\.(\d+)/.exec(version ?? "");

  return match ? Number(match[1]) * 1000 + Number(match[2]) : undefined;
};

/** The CloudWatch metrics of a mapping that the cluster publishes; the first one alone for alternatives. */
const publishedOf = (mapping: CloudWatchMapping, names: ReadonlySet<string>) => {
  const published = mapping.metrics.filter(({ name }) => names.has(name));

  return mapping.alternatives ? published.slice(0, 1) : published;
};

/**
 * EKS's control-plane metrics in CloudWatch (`AWS/EKS`, 1.28 and later), for the page's time
 * ranges. Which metrics the cluster publishes is asked once per session with ListMetrics, since
 * AWS's documents disagree on some names; then every mapping is one query of one GetMetricData,
 * billed per metric requested and metered by the cost guard.
 */
export class CloudWatchSourceRunner implements SourceRunner {
  private names?: Promise<ReadonlySet<string>>;

  constructor(
    private readonly source: SourceDefinition,
    private readonly dependencies: CloudWatchRunnerDependencies,
  ) {}

  async run(context: SourceContext): Promise<SourceResult> {
    const now = context.now();

    return failedResult(now, now, { reason: "not-exposed", message: "CloudWatch is read for time ranges only." });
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

    if (cloud.cloud !== "aws") {
      return this.unavailableResult(range, started, context.now(), {
        reason: "no-credentials",
        message: "CloudWatch needs the AWS credentials of an EKS cluster.",
      });
    }

    const version = minorOf(cloud.described.version);

    if (version !== undefined && version < 1028) {
      return this.unavailableResult(range, started, context.now(), {
        reason: "version",
        message: `EKS publishes control-plane metrics to CloudWatch from Kubernetes 1.28; the cluster runs ${cloud.described.version}.`,
      });
    }

    try {
      const module = await (this.dependencies.loadCloudWatch ?? loadCloudWatch)();
      const client = cloud.aws.client(
        "history",
        "cloudwatch",
        (config) => new module.CloudWatchClient(config as never),
      );
      const clusterName = cloud.identity.clusterName ?? cloud.target.clusterName;
      const dimensions = [{ Name: "ClusterName", Value: clusterName }];

      this.names ??= this.listMetrics(module, client, dimensions).catch((error) => {
        this.names = undefined;

        throw error;
      });

      const names = await this.names;
      const mappings = Object.entries(this.source.mappings) as [CatalogId, CloudWatchMapping][];
      const missing = new Map<CatalogId, Unavailable>();
      const queries: { id: CatalogId; metric: CloudWatchMapping["metrics"][number]; mapping: CloudWatchMapping }[] = [];

      for (const [id, mapping] of mappings) {
        const published = publishedOf(mapping, names);

        if (published.length === 0 || (mapping.derive === "ratio" && published.length < 2)) {
          missing.set(id, {
            reason: "not-exposed",
            message: `CloudWatch has no ${mapping.metrics.map(({ name }) => name).join(" or ")} for this cluster.`,
          });
          continue;
        }

        for (const metric of published) queries.push({ id, metric, mapping });
      }

      // A metric that several mappings read, with the same statistic, is requested and billed once.
      const keyOf = ({ metric, mapping }: (typeof queries)[number]) => `${metric.name}\0${mapping.statistic}`;
      const distinct = [...new Map(queries.map((query) => [keyOf(query), query])).values()];
      const fetched = await this.getMetricData(module, client, dimensions, distinct, range);
      const pointsOf = new Map(distinct.map((query, index) => [keyOf(query), fetched[index]]));
      const metrics = new Map<CatalogId, StoredMetric>();

      for (const [id, mapping] of mappings) {
        const own = queries.flatMap((query) =>
          query.id === id ? [{ ...query, points: pointsOf.get(keyOf(query))! }] : [],
        );

        if (own.length === 0) continue;

        const collector = new SeriesCollector();

        if (mapping.derive === "ratio") {
          const [numerator, denominator] = own;

          for (const [time, all] of denominator.points) {
            const part = numerator.points.get(time);

            if (part !== undefined && all > 0) collector.add({}, time, part / all);
          }
        } else {
          for (const { metric, points } of own) {
            for (const [time, value] of points) {
              collector.add(
                metric.standsFor ?? {},
                time,
                mapping.derive === "rate" ? value / range.stepSeconds : value,
              );
            }
          }

          collector.withTotal(mapping.total ?? "sum");
        }

        if (collector.isEmpty()) {
          missing.set(id, { reason: "not-exposed", message: "CloudWatch has no values for this range." });
        } else {
          metrics.set(id, collector.stored());
        }
      }

      return { time: context.now(), durationMs: context.now() - started, range, metrics, missing };
    } catch (error) {
      const unavailable = classifyAwsError(error, cloud.target, "cloudwatch:GetMetricData");

      return this.unavailableResult(range, started, context.now(), {
        ...unavailable,
        ...(unavailable.reason === "unreachable" ? { retryAt: context.now() + retryAfterMs } : {}),
      });
    }
  }

  private async listMetrics(
    module: CloudWatchModule,
    client: InstanceType<CloudWatchModule["CloudWatchClient"]>,
    dimensions: { Name: string; Value: string }[],
  ): Promise<ReadonlySet<string>> {
    const names = new Set<string>();
    let token: string | undefined;
    let page = 0;

    do {
      const answer = await client.send(
        new module.ListMetricsCommand({ Namespace: "AWS/EKS", Dimensions: dimensions, NextToken: token }),
      );

      for (const metric of answer.Metrics ?? []) {
        if (metric.MetricName) names.add(metric.MetricName);
      }

      token = answer.NextToken;
      page += 1;
    } while (token && page < maxPages);

    return names;
  }

  private async getMetricData(
    module: CloudWatchModule,
    client: InstanceType<CloudWatchModule["CloudWatchClient"]>,
    dimensions: { Name: string; Value: string }[],
    queries: readonly { metric: { name: string }; mapping: CloudWatchMapping }[],
    range: HistoryRange,
  ): Promise<Map<number, number>[]> {
    const values = queries.map(() => new Map<number, number>());

    if (queries.length === 0) return values;

    let token: string | undefined;
    let page = 0;

    do {
      const answer = await client.send(
        new module.GetMetricDataCommand({
          MetricDataQueries: queries.map(({ metric, mapping }, index) => ({
            Id: `q${index}`,
            MetricStat: {
              Metric: { Namespace: mapping.namespace, MetricName: metric.name, Dimensions: dimensions },
              Period: range.stepSeconds,
              Stat: mapping.statistic,
            },
            ReturnData: true,
          })),
          StartTime: new Date(range.startMs),
          EndTime: new Date(range.endMs),
          ScanBy: "TimestampAscending",
          NextToken: token,
        }),
      );

      for (const result of answer.MetricDataResults ?? []) {
        const index = Number(result.Id?.slice(1));
        const timestamps = result.Timestamps ?? [];

        timestamps.forEach((time, at) => {
          const value = result.Values?.[at];

          if (values[index] && value !== undefined) values[index].set(new Date(time).getTime(), value);
        });
      }

      token = answer.NextToken;
      page += 1;
    } while (token && page < maxPages);

    return values;
  }
}
