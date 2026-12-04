/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ClusterId } from "../../../../common/cluster-types";

/** Sent to the cluster's view when its connection was refused because another connection is the same cluster and user. */
export interface DuplicateConnectionNotice {
  otherClusterId: ClusterId;
  otherClusterName: string;
}

export const duplicateConnectionChannelFor = (clusterId: ClusterId) => `cluster:${clusterId}:duplicate-connection`;

/** What identifies a connection: which cluster it reaches and who it acts as. Equal fingerprints are the same connection. */
export interface ConnectionFingerprint {
  cluster: string;
  user: string;
}

export const fingerprintsMatch = (a: ConnectionFingerprint, b: ConnectionFingerprint) =>
  a.cluster === b.cluster && a.user === b.user;
