/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { fingerprintsMatch } from "../common/duplicate-connection";

import type { ClusterId } from "../../../../common/cluster-types";
import type { ConnectionFingerprint } from "../common/duplicate-connection";

export interface ConnectedEntry {
  clusterId: ClusterId;
  clusterName: string;
}

export interface ConnectionGuard {
  /**
   * Records the connection under its fingerprint. Returns the other connected
   * cluster entry with the same fingerprint instead, when there is one, and
   * records nothing then.
   */
  claim(entry: ConnectedEntry, fingerprint: ConnectionFingerprint): ConnectedEntry | undefined;
  /** Records the connection without looking for another, for a user who chose to connect anyway. */
  claimAnyway(entry: ConnectedEntry, fingerprint: ConnectionFingerprint): void;
  release(clusterId: ClusterId): void;
}

const connectionGuardInjectable = getInjectable({
  id: "connection-guard",
  instantiate: (): ConnectionGuard => {
    const connected = new Map<ClusterId, ConnectedEntry & { fingerprint: ConnectionFingerprint }>();

    return {
      claim: (entry, fingerprint) => {
        for (const other of connected.values()) {
          if (other.clusterId !== entry.clusterId && fingerprintsMatch(other.fingerprint, fingerprint)) {
            return { clusterId: other.clusterId, clusterName: other.clusterName };
          }
        }

        connected.set(entry.clusterId, { ...entry, fingerprint });

        return undefined;
      },
      claimAnyway: (entry, fingerprint) => {
        connected.set(entry.clusterId, { ...entry, fingerprint });
      },
      release: (clusterId) => {
        connected.delete(clusterId);
      },
    };
  },
});

export default connectionGuardInjectable;
