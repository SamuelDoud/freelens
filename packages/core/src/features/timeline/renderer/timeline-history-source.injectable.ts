/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { noTimelineHistory } from "../common/collect";

import type { TimelineHistorySource } from "../common/collect";

/**
 * The history the timeline merges with what the cluster keeps. Without the in-cluster Freelens
 * server there is none; with it, this is `createServerTimelineHistory` over the server's API.
 */
const timelineHistorySourceInjectable = getInjectable({
  id: "timeline-history-source",
  instantiate: (): TimelineHistorySource => noTimelineHistory,
});

export default timelineHistorySourceInjectable;
