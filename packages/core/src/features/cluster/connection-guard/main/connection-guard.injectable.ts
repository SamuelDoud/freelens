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
   * Records the connection under its fingerprint, with what disconnects it.
   * Returns the other connected cluster entry with the same fingerprint
   * instead, when there is one, and records nothing then.
   */
  claim(entry: ConnectedEntry, fingerprint: ConnectionFingerprint, disconnect: () => void): ConnectedEntry | undefined;
  /**
   * Records the connection under its fingerprint after disconnecting the
   * other connected entry with the same fingerprint, which it returns: the
   * user chose this entry over that one.
   */
  replace(
    entry: ConnectedEntry,
    fingerprint: ConnectionFingerprint,
    disconnect: () => void,
  ): ConnectedEntry | undefined;
  release(clusterId: ClusterId): void;
}

interface Claim extends ConnectedEntry {
  readonly fingerprint: ConnectionFingerprint;
  readonly disconnect: () => void;
}

const connectionGuardInjectable = getInjectable({
  id: "connection-guard",
  instantiate: (): ConnectionGuard => {
    const connected = new Map<ClusterId, Claim>();

    const otherWith = (clusterId: ClusterId, fingerprint: ConnectionFingerprint) =>
      [...connected.values()].find(
        (other) => other.clusterId !== clusterId && fingerprintsMatch(other.fingerprint, fingerprint),
      );

    return {
      claim: (entry, fingerprint, disconnect) => {
        const other = otherWith(entry.clusterId, fingerprint);

        if (other) {
          return { clusterId: other.clusterId, clusterName: other.clusterName };
        }

        connected.set(entry.clusterId, { ...entry, fingerprint, disconnect });

        return undefined;
      },
      replace: (entry, fingerprint, disconnect) => {
        const other = otherWith(entry.clusterId, fingerprint);

        if (other) {
          connected.delete(other.clusterId);
          other.disconnect();
        }

        connected.set(entry.clusterId, { ...entry, fingerprint, disconnect });

        return other && { clusterId: other.clusterId, clusterName: other.clusterName };
      },
      release: (clusterId) => {
        connected.delete(clusterId);
      },
    };
  },
});

export default connectionGuardInjectable;
