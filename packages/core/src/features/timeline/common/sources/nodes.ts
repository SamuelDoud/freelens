/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isInWindow } from "../timeline-entry";
import { writesTo } from "./managed-fields";
import { iso, oneLine, parseTime, refOf } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineSeverity, TimelineWindow } from "../timeline-entry";

const pressureTypes = new Set(["MemoryPressure", "DiskPressure", "PIDPressure", "NetworkUnavailable"]);

/**
 * What happened to a node that overlaps the window: it is or went not ready, under pressure, or
 * cordoned. A condition that went bad before the window and still holds is there with its real time.
 */
export const nodeEntries = (node: RawObject, window: TimelineWindow): TimelineEntry[] => {
  const ref = refOf(node, "v1", "Node");
  const entries: TimelineEntry[] = [];

  for (const condition of (node.status?.conditions ?? []) as RawObject[]) {
    const time = parseTime(condition.lastTransitionTime);

    if (!Number.isFinite(time) || time > window.until) continue;

    const bad =
      (condition.type === "Ready" && condition.status !== "True") ||
      (pressureTypes.has(condition.type) && condition.status === "True");
    const recovered = condition.type === "Ready" && condition.status === "True" && isInWindow(time, window);

    if (!bad && !recovered) continue;

    // A good condition that turned in the window, or a bad one that holds now.
    if (!bad && time < window.since) continue;

    const severity: TimelineSeverity = recovered ? "info" : condition.type === "Ready" ? "critical" : "warning";

    entries.push({
      id: `condition:${ref.uid ?? ref.name}:${condition.type}:${iso(time)}`,
      time: iso(time),
      kind: "node",
      severity,
      object: ref,
      summary: oneLine(
        recovered
          ? `Node ${ref.name} Ready again`
          : `Node ${ref.name} ${condition.type === "Ready" ? `not ready (${condition.status})` : condition.type}${
              condition.reason ? `: ${condition.reason}` : ""
            }`,
      ),
      detail: condition.message ? oneLine(condition.message, 1000) : undefined,
      source: "cluster",
    });
  }

  if (node.spec?.unschedulable) {
    const taint = (node.spec?.taints ?? []).find((item: RawObject) => item.key === "node.kubernetes.io/unschedulable");
    const write = writesTo(node, ["spec", "unschedulable"])[0];
    const time = parseTime(taint?.timeAdded) || write?.time;

    if (Number.isFinite(time) && time <= window.until) {
      entries.push({
        id: `cordon:${ref.name}:${iso(time)}`,
        time: iso(time),
        kind: "node",
        severity: "warning",
        object: ref,
        summary: `Node ${ref.name} cordoned`,
        actor: write?.manager,
        source: "cluster",
      });
    }
  }

  return entries;
};
