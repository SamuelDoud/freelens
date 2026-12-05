/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import changeSettingsInjectable from "../../change-records/renderer/change-settings.injectable";
import localChangeLogInjectable from "../../change-records/renderer/local-change-log.injectable";
import { collectTimeline } from "../common/collect";
import timelineHistorySourceInjectable from "./timeline-history-source.injectable";
import timelineKubeInjectable from "./timeline-kube.injectable";

import type { TimelineResult, TimelineTarget } from "../common/collect";
import type { TimelineWindow } from "../common/timeline-entry";

export type LoadTimeline = (
  target: TimelineTarget,
  window: TimelineWindow,
  signal?: AbortSignal,
) => Promise<TimelineResult>;

/** Reads an object's timeline in the cluster frame, with this computer's change log. */
const loadTimelineInjectable = getInjectable({
  id: "load-timeline",
  instantiate: (di): LoadTimeline => {
    const get = di.inject(timelineKubeInjectable);
    const localLog = di.inject(localChangeLogInjectable);
    const changeSettings = di.inject(changeSettingsInjectable);
    const history = di.inject(timelineHistorySourceInjectable);

    return async (target, window, signal) => {
      if (!localLog.loaded()) {
        await localLog.reload().catch(() => {});
      }

      // A failed first answer is asked again: a source read once and wrongly skipped would stay skipped.
      if (changeSettings.installed() === undefined) {
        await changeSettings.refresh().catch(() => {});
      }

      return collectTimeline(
        target,
        window,
        {
          get,
          localChangeRecords: () => localLog.records(),
          changeRecordsInCluster: () => changeSettings.installed(),
          history,
        },
        signal,
      );
    };
  },
});

export default loadTimelineInjectable;
