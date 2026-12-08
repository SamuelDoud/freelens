/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { cloudFeatures, cloudIds } from "./clouds";

import type { CloudFeature, CloudId } from "./clouds";

/**
 * The monthly limit on billed cloud reads: scaled with the clusters that use them (the default),
 * a fixed amount, or none at all, which leaves only the free calls.
 */
export type CloudLimitMode = "scaled" | "fixed" | "none";

export interface CloudPreferences {
  /** The global switch: off, Freelens makes no cloud call at all. */
  readonly enabled: boolean;
  readonly clouds: Readonly<Record<CloudId, boolean>>;
  readonly features: Readonly<Record<CloudFeature, boolean>>;
  readonly limit: {
    readonly mode: CloudLimitMode;
    /** The limit of the fixed mode, in US dollars a month. */
    readonly fixedUsd: number;
  };
}

export const defaultFixedLimitUsd = 5;

export const defaultCloudPreferences: CloudPreferences = {
  enabled: true,
  clouds: { aws: true, gcp: true, azure: true },
  features: Object.fromEntries(cloudFeatures.map(({ id, defaultOn }) => [id, defaultOn])) as Record<
    CloudFeature,
    boolean
  >,
  limit: { mode: "scaled", fixedUsd: defaultFixedLimitUsd },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readSwitches = <Key extends string>(value: unknown, defaults: Readonly<Record<Key, boolean>>) => {
  const stored = isRecord(value) ? value : {};

  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, typeof stored[key] === "boolean" ? stored[key] : fallback]),
  ) as Record<Key, boolean>;
};

const isLimitMode = (value: unknown): value is CloudLimitMode =>
  value === "scaled" || value === "fixed" || value === "none";

/** The stored cloud settings, with anything missing or malformed replaced by its default. */
export const readCloudPreferences = (value: unknown): CloudPreferences => {
  const stored = isRecord(value) ? value : {};
  const limit = isRecord(stored.limit) ? stored.limit : {};
  const fixedUsd = limit.fixedUsd;

  return {
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : defaultCloudPreferences.enabled,
    clouds: readSwitches(stored.clouds, defaultCloudPreferences.clouds),
    features: readSwitches(stored.features, defaultCloudPreferences.features),
    limit: {
      mode: isLimitMode(limit.mode) ? limit.mode : defaultCloudPreferences.limit.mode,
      fixedUsd:
        typeof fixedUsd === "number" && Number.isFinite(fixedUsd) && fixedUsd >= 0
          ? fixedUsd
          : defaultCloudPreferences.limit.fixedUsd,
    },
  };
};

const changedSwitches = <Key extends string>(
  value: Readonly<Record<Key, boolean>>,
  defaults: Readonly<Record<Key, boolean>>,
) => {
  const changed = Object.entries(value).filter(([key, on]) => defaults[key as Key] !== on);

  return changed.length ? Object.fromEntries(changed) : undefined;
};

/** What is stored: only what differs from the defaults, nothing while all is as it ships. */
export const storeCloudPreferences = (value: CloudPreferences): Record<string, unknown> | undefined => {
  const defaults = defaultCloudPreferences;
  const stored: Record<string, unknown> = {
    ...(value.enabled !== defaults.enabled ? { enabled: value.enabled } : {}),
    ...(changedSwitches(value.clouds, defaults.clouds)
      ? { clouds: changedSwitches(value.clouds, defaults.clouds) }
      : {}),
    ...(changedSwitches(value.features, defaults.features)
      ? { features: changedSwitches(value.features, defaults.features) }
      : {}),
    ...(value.limit.mode !== defaults.limit.mode || value.limit.fixedUsd !== defaults.limit.fixedUsd
      ? { limit: { mode: value.limit.mode, fixedUsd: value.limit.fixedUsd } }
      : {}),
  };

  return Object.keys(stored).length ? stored : undefined;
};

/** The settings of one cluster, in its Cluster Settings → Cloud. */
export interface ClusterCloudPreferences {
  /** Cloud calls off for this cluster only. */
  readonly off?: boolean;
  /** The provider the user chose, over detection: "generic" makes no cloud call. Auto when undefined. */
  readonly provider?: string;
  /** Credentials the user named, for a cluster whose kubeconfig ties none (a static token, a certificate). */
  readonly aws?: { readonly profile?: string; readonly region?: string; readonly clusterName?: string };
  readonly gcp?: { readonly project?: string; readonly location?: string; readonly clusterName?: string };
}

export const isCloudId = (value: unknown): value is CloudId => cloudIds.includes(value as CloudId);
