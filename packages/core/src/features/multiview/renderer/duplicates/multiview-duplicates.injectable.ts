/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { fingerprintOf } from "../../../cluster/connection-guard/common/duplicate-connection";
import clustersInjectable from "../../../cluster/storage/common/clusters.injectable";
import { multiViewDuplicates } from "../../common/multiview-duplicates";

import type { MultiViewDuplicates } from "../../common/multiview-duplicates";

export type GetMultiViewDuplicates = (clusterIds: readonly string[]) => MultiViewDuplicates;

/** The duplicates of a multiview's clusters, as the fingerprints the clusters keep of their last connections say. */
const multiViewDuplicatesInjectable = getInjectable({
  id: "multiview-duplicates",
  instantiate: (di): GetMultiViewDuplicates => {
    const clusters = di.inject(clustersInjectable);

    return (clusterIds) =>
      multiViewDuplicates(
        clusterIds,
        clusters.get().map((cluster) => ({
          id: cluster.id,
          connected: !cluster.disconnected.get(),
          fingerprint: fingerprintOf(cluster.metadata),
        })),
      );
  },
});

export default multiViewDuplicatesInjectable;
