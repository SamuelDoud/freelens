/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ClusterFrameHandler } from "../../../../renderer/components/cluster-manager/cluster-frame-handler";
import type { CombinedFrames } from "./combined-session";

/** The frames of the clusters as the root frame reaches them: by `postMessage`, told apart by their window. */
export const combinedFrames = (
  clusterFrames: Pick<ClusterFrameHandler, "postToFrame" | "clusterIdOfWindow">,
): CombinedFrames => ({
  post: (clusterId, message) => clusterFrames.postToFrame(clusterId, message),
  clusterIdOf: (source) => clusterFrames.clusterIdOfWindow(source),
  listen: (listener) => {
    const onMessage = (event: MessageEvent) => listener(event);

    window.addEventListener("message", onMessage);

    return () => window.removeEventListener("message", onMessage);
  },
});
