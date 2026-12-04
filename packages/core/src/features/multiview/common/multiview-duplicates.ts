/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { duplicatesAmong, fingerprintsMatch } from "../../cluster/connection-guard/common/duplicate-connection";

import type { ConnectionFingerprint } from "../../cluster/connection-guard/common/duplicate-connection";

export interface ClusterConnectionFacts {
  readonly id: string;
  readonly connected: boolean;
  /** The fingerprint of its last connection, when it has connected before. */
  readonly fingerprint?: ConnectionFingerprint;
}

/** What makes two clusters of a multiview, or one of it and another entry, the same connection. */
export interface MultiViewDuplicates {
  /** A cluster of the multiview that is the same cluster and user as an earlier one of it, with that one. */
  readonly inView: ReadonlyMap<string, string>;
  /**
   * A cluster of the multiview, not connected, that is the same cluster and user as another
   * entry, outside the multiview, that is connected: the guard would refuse to connect it.
   */
  readonly elsewhere: ReadonlyMap<string, string>;
}

/** The clusters a multiview must not connect, or list, as long as they are duplicates. */
export const leftOut = (duplicates: MultiViewDuplicates): Set<string> =>
  new Set([...duplicates.inView.keys(), ...duplicates.elsewhere.keys()]);

/** The duplicates among the clusters of a multiview and the other entries, by the fingerprints of their last connections. */
export function multiViewDuplicates(
  clusterIds: readonly string[],
  clusters: readonly ClusterConnectionFacts[],
): MultiViewDuplicates {
  const byId = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  const isConnected = (clusterId: string) => byId.get(clusterId)?.connected ?? false;
  // Of two duplicates, the one connected already is the one used: using it disconnects nothing.
  const preferred = [...clusterIds.filter(isConnected), ...clusterIds.filter((clusterId) => !isConnected(clusterId))];
  const inView = duplicatesAmong(preferred, (clusterId) => byId.get(clusterId)?.fingerprint);
  const elsewhere = new Map<string, string>();
  const members = new Set(clusterIds);

  for (const clusterId of clusterIds) {
    const member = byId.get(clusterId);

    if (!member?.fingerprint || member.connected || inView.has(clusterId)) {
      continue;
    }

    const other = clusters.find(
      (cluster) =>
        !members.has(cluster.id) &&
        cluster.connected &&
        cluster.fingerprint &&
        fingerprintsMatch(cluster.fingerprint, member.fingerprint!),
    );

    if (other) {
      elsewhere.set(clusterId, other.id);
    }
  }

  return { inView, elsewhere };
}
