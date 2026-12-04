/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { describeTimeline } from "../common/describe";
import loadTimelineInjectable from "./load-timeline.injectable";

import type { AiTimelineTools } from "../../ai-chat/renderer/tool-executor";

/** The longest a `recent_changes` call reads before it gives up. */
const timeoutMs = 60_000;

/** The timeline as the AI chat's `recent_changes` tool reads it. Nothing here changes the cluster. */
const aiTimelineToolsInjectable = getInjectable({
  id: "ai-timeline-tools",
  instantiate: (di): AiTimelineTools => {
    const load = di.inject(loadTimelineInjectable);

    return {
      recentChanges: async (target, windowMinutes) => {
        const now = Date.now();
        const result = await load(
          target,
          { since: now - windowMinutes * 60_000, until: now },
          AbortSignal.timeout(timeoutMs),
        );

        return describeTimeline(result);
      },
    };
  },
});

export default aiTimelineToolsInjectable;
