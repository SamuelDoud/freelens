/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { runInAction } from "mobx";
import showDetailsInjectable from "../../../renderer/components/kube-detail-params/show-details.injectable";
import { timelineKinds } from "../common/collect";
import timelineFocusInjectable, { timelineKey } from "./timeline-focus.injectable";

/** How far past a moment the timeline still reads, so that the moment's own entries show. */
const afterMs = 5 * 60_000;

/** The time a finding's evidence names, such as when a container was killed; now otherwise. */
export const findingTime = (finding: { readonly evidence?: string; readonly message: string }, now: number) => {
  const match = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})/.exec(
    `${finding.evidence ?? ""} ${finding.message}`,
  );
  const time = match ? Date.parse(match[0]) : Number.NaN;

  return Number.isFinite(time) && time <= now ? time : now;
};

export interface OpenTimelineRequest {
  /** The object whose timeline opens. */
  readonly object: { readonly kind: string; readonly namespace?: string; readonly name: string };
  /** Its details to open; the details shown already when undefined. */
  readonly selfLink?: string;
  /** The moment the timeline should end at, in epoch milliseconds. */
  readonly at: number;
}

const kinds = new Set<string>(timelineKinds);

/**
 * The object whose timeline tells what changed before a finding: the object itself when it has a
 * timeline, its namespace otherwise; undefined for a cluster-scoped object such as a node.
 */
export const timelineObjectOf = (finding: {
  readonly kind: string;
  readonly namespace?: string;
  readonly name: string;
  readonly selfLink: string;
}): { object: OpenTimelineRequest["object"]; selfLink: string } | undefined => {
  if (kinds.has(finding.kind)) {
    return { object: finding, selfLink: finding.selfLink };
  }

  return finding.namespace
    ? {
        object: { kind: "Namespace", name: finding.namespace },
        selfLink: `/api/v1/namespaces/${encodeURIComponent(finding.namespace)}`,
      }
    : undefined;
};

export type OpenTimeline = (request: OpenTimelineRequest) => void;

/** Opens an object's timeline at a moment, in its details. */
const openTimelineInjectable = getInjectable({
  id: "open-timeline",
  instantiate: (di): OpenTimeline => {
    const focus = di.inject(timelineFocusInjectable);

    return ({ object, selfLink, at }) => {
      runInAction(() => focus.set({ key: timelineKey(object), until: at + afterMs }));

      if (selfLink) {
        di.inject(showDetailsInjectable)(selfLink);
      }
    };
  },
});

export default openTimelineInjectable;
