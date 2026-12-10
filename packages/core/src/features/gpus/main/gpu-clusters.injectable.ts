/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";

export interface GpuClusters {
  readonly set: (clusterId: string, gpuNodes: number) => void;
  /** Whether the cluster's frame last said it has GPU nodes. */
  readonly has: (clusterId: string) => boolean;
}

/** The clusters with GPUs, as their frames report them: the AI tool `gpu_health` is offered only for those. */
const gpuClustersInjectable = getInjectable({
  id: "gpu-clusters",
  instantiate: (): GpuClusters => {
    const clusters = new Set<string>();

    return {
      set: (clusterId, gpuNodes) => {
        if (gpuNodes > 0) clusters.add(clusterId);
        else clusters.delete(clusterId);
      },
      has: (clusterId) => clusters.has(clusterId),
    };
  },
});

export default gpuClustersInjectable;
