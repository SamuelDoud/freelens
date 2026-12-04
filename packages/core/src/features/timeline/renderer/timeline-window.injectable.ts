/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

const hour = 3_600_000;

/** The windows the timeline offers. The cluster keeps Events for about an hour; revisions and records for longer. */
export const timelineWindows = { "1h": hour, "6h": 6 * hour, "24h": 24 * hour, "7d": 7 * 24 * hour } as const;

export type TimelineWindowKey = keyof typeof timelineWindows;

/** The window of every timeline of the frame: the user's last choice holds from one object to the next. */
const timelineWindowInjectable = getInjectable({
  id: "timeline-window",
  instantiate: () => observable.box<TimelineWindowKey>("24h"),
});

export default timelineWindowInjectable;
