/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { apiKubePrefix } from "../../../common/vars";
import freelensServerOfHostedClusterInjectable from "../../freelens-server/renderer/freelens-server-of-hosted-cluster.injectable";
import { createServerTimelineHistory, fetchServerJson } from "../common/server-history";

import type { TimelineHistorySource } from "../common/collect";

/**
 * The history the timeline merges with what the cluster keeps: the in-cluster Freelens server's,
 * while the cluster is on a server that records it. Its requests go the way of the cluster's API
 * requests, through the cluster's proxy, signed in as the user.
 */
const timelineHistorySourceInjectable = getInjectable({
  id: "timeline-history-source",
  instantiate: (di): TimelineHistorySource => {
    const server = di.inject(freelensServerOfHostedClusterInjectable);

    return createServerTimelineHistory(
      () => server.get().has("timeline"),
      fetchServerJson(
        () => new URL(apiKubePrefix, globalThis.location.href).toString(),
        (input, init) => globalThis.fetch(input, init),
      ),
    );
  },
});

export default timelineHistorySourceInjectable;
