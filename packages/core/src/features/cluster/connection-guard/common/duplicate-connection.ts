/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ClusterId } from "../../../../common/cluster-types";

/**
 * Sent to a cluster's view when it lost to another connection that is the
 * same cluster and user: its connection was refused (`refused`), or another
 * entry was connected in its place (`replaced`).
 */
export interface DuplicateConnectionNotice {
  otherClusterId: ClusterId;
  otherClusterName: string;
  reason?: "refused" | "replaced";
}

export const duplicateConnectionChannelFor = (clusterId: ClusterId) => `cluster:${clusterId}:duplicate-connection`;

/** What identifies a connection: which cluster it reaches and who it acts as. Equal fingerprints are the same connection. */
export interface ConnectionFingerprint {
  cluster: string;
  user: string;
}

export const fingerprintsMatch = (a: ConnectionFingerprint, b: ConnectionFingerprint) =>
  a.cluster === b.cluster && a.user === b.user;

/**
 * The key of a cluster's metadata that keeps the fingerprint of its last
 * connection, for the views to warn of duplicates before connecting.
 */
export const connectionFingerprintMetadataKey = "connectionFingerprint";

/** Whether a fingerprint says who and what for certain; one made up for want of an answer is never kept. */
export const isKnownFingerprint = (fingerprint: ConnectionFingerprint) =>
  !fingerprint.cluster.startsWith("unknown:") && !fingerprint.user.startsWith("unknown:");

/** The fingerprint a cluster's metadata keeps, if it is one. */
export const fingerprintOf = (metadata: Record<string, unknown>): ConnectionFingerprint | undefined => {
  const value = metadata[connectionFingerprintMetadataKey];

  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  const { cluster, user } = value as Record<string, unknown>;

  return typeof cluster === "string" && typeof user === "string" ? { cluster, user } : undefined;
};

/**
 * The entries among `clusterIds` that the last connection of each found to be
 * the same cluster and user as an earlier one of the list, with that earlier one.
 */
export const duplicatesAmong = (
  clusterIds: readonly ClusterId[],
  fingerprintOfCluster: (clusterId: ClusterId) => ConnectionFingerprint | undefined,
): Map<ClusterId, ClusterId> => {
  const duplicates = new Map<ClusterId, ClusterId>();
  const seen: { clusterId: ClusterId; fingerprint: ConnectionFingerprint }[] = [];

  for (const clusterId of clusterIds) {
    const fingerprint = fingerprintOfCluster(clusterId);

    if (!fingerprint) {
      continue;
    }

    const first = seen.find((other) => fingerprintsMatch(other.fingerprint, fingerprint));

    if (first) {
      duplicates.set(clusterId, first.clusterId);
    } else {
      seen.push({ clusterId, fingerprint });
    }
  }

  return duplicates;
};
