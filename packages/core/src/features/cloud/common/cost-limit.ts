/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { CloudLimitMode, CloudPreferences } from "./preferences";

/**
 * The default limit, which scales with the clusters that made a billed read this month:
 * - base: one person's casual use;
 * - per cluster: the history reads of one cluster used most working days (one EKS page left open
 *   for a working day reads about $0.03 of CloudWatch);
 * - per node: bigger clusters are watched longer, and GKE and managed Prometheus return more series
 *   on bigger control planes;
 * - cap: bounds a large fleet.
 */
export const scaledLimit = {
  baseUsd: 1,
  perClusterUsd: 0.5,
  perNodeUsd: 0.005,
  capUsd: 25,
} as const;

/** A cluster the limit counts: one that made a billed read this month, with the most nodes seen this month. */
export interface CountedCluster {
  readonly nodes: number;
}

const roundUsd = (usd: number) => Math.round(usd * 1e6) / 1e6;

export const scaledLimitUsd = (clusters: readonly CountedCluster[]): number =>
  roundUsd(
    Math.min(
      scaledLimit.capUsd,
      scaledLimit.baseUsd +
        clusters.reduce(
          (sum, { nodes }) => sum + scaledLimit.perClusterUsd + scaledLimit.perNodeUsd * Math.max(0, nodes),
          0,
        ),
    ),
  );

/**
 * The month's limit. The scaled one never goes down within the month, so that it never falls below
 * what was already spent when a cluster's node count drops: `highWaterUsd` is the highest it was.
 */
export const monthlyLimitUsd = (
  limit: CloudPreferences["limit"],
  clusters: readonly CountedCluster[],
  highWaterUsd = 0,
): number => {
  switch (limit.mode) {
    case "none":
      return 0;
    case "fixed":
      return limit.fixedUsd;
    case "scaled":
      return Math.max(highWaterUsd, scaledLimitUsd(clusters));
  }
};

export type BilledDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: "no-billed-reads" | "limit-reached"; readonly message: string };

/**
 * Whether a billed call may be made: what is spent, plus what calls in flight reserved, plus this
 * call's estimate, must stay within the limit.
 */
export const decideBilledCall = ({
  mode,
  limitUsd,
  spentUsd,
  reservedUsd,
  estimateUsd,
}: {
  mode: CloudLimitMode;
  limitUsd: number;
  spentUsd: number;
  reservedUsd: number;
  estimateUsd: number;
}): BilledDecision => {
  if (mode === "none") {
    return {
      allowed: false,
      reason: "no-billed-reads",
      message: "Billed cloud reads are off in Preferences → Cloud; only free calls are made.",
    };
  }

  if (roundUsd(spentUsd + reservedUsd + estimateUsd) > limitUsd) {
    return {
      allowed: false,
      reason: "limit-reached",
      message: `The monthly limit on billed cloud reads is reached: ${formatUsd(spentUsd)} of ${formatUsd(limitUsd)}.`,
    };
  }

  return { allowed: true };
};

/** The thresholds the user is told about, once each a month. */
export const cloudNoticeThresholds = [0.8, 1] as const;

/** The highest threshold that spending crossed, if any. */
export const crossedThreshold = (spentUsd: number, limitUsd: number): number | undefined => {
  if (limitUsd <= 0) {
    return undefined;
  }

  return [...cloudNoticeThresholds].reverse().find((threshold) => roundUsd(spentUsd) >= roundUsd(threshold * limitUsd));
};

/** Dollars with cents, and two significant digits below a cent, as cloud reads often cost fractions of one. */
export const formatUsd = (usd: number): string => {
  if (usd === 0) {
    return "$0";
  }

  if (usd < 0.01) {
    return `$${Number(usd.toPrecision(2))}`;
  }

  return `$${usd.toFixed(2)}`;
};

const formatCount = (count: number) => count.toLocaleString("en-US");

/** The limit row of Preferences → Cloud, in words. */
export const describeLimit = ({
  limit,
  limitUsd,
  spentUsd,
  clusters,
}: {
  limit: CloudPreferences["limit"];
  limitUsd: number;
  spentUsd: number;
  clusters: readonly CountedCluster[];
}): string => {
  switch (limit.mode) {
    case "none":
      return "No billed reads: the Kubernetes API sources and the free cloud calls (describe and get) still work.";
    case "fixed":
      return `Fixed at ${formatUsd(limit.fixedUsd)} a month; ${formatUsd(spentUsd)} used.`;
    case "scaled": {
      const nodes = clusters.reduce((sum, cluster) => sum + cluster.nodes, 0);
      const counted = clusters.length === 1 ? "1 cluster" : `${formatCount(clusters.length)} clusters`;

      return (
        `Scales with your clusters: ${formatUsd(scaledLimit.baseUsd)}, plus ${formatUsd(scaledLimit.perClusterUsd)} per cloud cluster, ` +
        `plus ${formatUsd(scaledLimit.perNodeUsd)} per node, at most ${formatUsd(scaledLimit.capUsd)}. ` +
        `This month: ${formatUsd(limitUsd)} (${counted}, ${formatCount(nodes)} nodes); ${formatUsd(spentUsd)} used.`
      );
    }
  }
};
