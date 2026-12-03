/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The change-record settings of one cluster. */
export interface ClusterChangeSettings {
  /** Whether changes are recorded in the cluster too; on by default once the cluster can hold them. */
  readonly recordInCluster?: boolean;
  /** Where the records and locks of cluster-scoped objects go; the cluster's shared setting otherwise. */
  readonly clusterScopedNamespace?: string;
  /** When this computer last pruned the cluster's old records, in milliseconds since the epoch. */
  readonly lastPrunedAt?: number;
}

export interface ChangeRecordsPreferences {
  readonly clusters: Readonly<Record<string, ClusterChangeSettings>>;
}

export const defaultChangeRecordsPreferences: ChangeRecordsPreferences = { clusters: {} };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readChangeRecordsPreferences = (value: unknown): ChangeRecordsPreferences => {
  const clusters = isObject(value) && isObject(value.clusters) ? value.clusters : {};

  return {
    clusters: Object.fromEntries(
      Object.entries(clusters)
        .filter((entry): entry is [string, Record<string, unknown>] => isObject(entry[1]))
        .map(([clusterId, settings]) => [
          clusterId,
          {
            ...(typeof settings.recordInCluster === "boolean" ? { recordInCluster: settings.recordInCluster } : {}),
            ...(typeof settings.clusterScopedNamespace === "string" && settings.clusterScopedNamespace
              ? { clusterScopedNamespace: settings.clusterScopedNamespace }
              : {}),
            ...(typeof settings.lastPrunedAt === "number" ? { lastPrunedAt: settings.lastPrunedAt } : {}),
          },
        ]),
    ),
  };
};
