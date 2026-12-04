/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isInWindow } from "../timeline-entry";
import { iso, oneLine, parseTime, refOf } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineWindow } from "../timeline-entry";

/**
 * The containers that terminated in the window, from what each pod keeps: the last termination of
 * each container, and the end of a container that does not run any more. An earlier restart of the
 * same container is gone; its count shows.
 */
export const terminationEntries = (pods: readonly RawObject[], window: TimelineWindow): TimelineEntry[] =>
  pods.flatMap((pod) => {
    const ref = refOf(pod, "v1", "Pod");
    const statuses: RawObject[] = [
      ...(pod.status?.initContainerStatuses ?? []),
      ...(pod.status?.containerStatuses ?? []),
    ];

    return statuses.flatMap((status): TimelineEntry[] => {
      const ends: RawObject[] = [
        status.lastState?.terminated,
        // A container that ended for good, such as one of a failed Job, has no restart to show it.
        status.state?.terminated?.exitCode ? status.state.terminated : undefined,
      ].filter(Boolean);

      return ends.flatMap((terminated): TimelineEntry[] => {
        const finished = parseTime(terminated.finishedAt);

        if (!isInWindow(finished, window)) return [];

        const oom = terminated.reason === "OOMKilled";
        const exitCode = Number(terminated.exitCode ?? 0);

        return [
          {
            id: `restart:${ref.uid}:${status.name}:${iso(finished)}`,
            time: iso(finished),
            kind: oom ? "oom" : "restart",
            severity: oom ? "critical" : exitCode === 0 ? "info" : "warning",
            object: ref,
            summary: oneLine(
              `Container ${status.name} ${terminated.reason ?? "terminated"} (exit ${exitCode})${
                status.restartCount ? `, ${status.restartCount} restarts` : ""
              }`,
            ),
            detail: terminated.message ? oneLine(terminated.message, 1000) : undefined,
            source: "cluster",
          },
        ];
      });
    });
  });

/** The nodes the pods run on, those with terminations in the window first. */
export const nodesOfPods = (pods: readonly RawObject[], terminated: ReadonlySet<string>) => {
  const counts = new Map<string, number>();

  for (const pod of pods) {
    const node = pod.spec?.nodeName;

    if (node) counts.set(node, (counts.get(node) ?? 0) + (terminated.has(pod.metadata?.uid) ? 1000 : 1));
  }

  return [...counts.entries()].sort((left, right) => right[1] - left[1]).map(([node]) => node);
};
