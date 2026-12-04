/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isInWindow } from "../timeline-entry";
import { iso, oneLine, parseTime, refOf } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineWindow } from "../timeline-entry";

/** Whether an autoscaler scales a workload. */
export const scalesTarget = (hpa: RawObject, kind: string, name: string) =>
  hpa.spec?.scaleTargetRef?.kind === kind && hpa.spec?.scaleTargetRef?.name === name;

/** An autoscaler's last scale and the conditions that turned in the window. */
export const hpaEntries = (hpa: RawObject, window: TimelineWindow): TimelineEntry[] => {
  const ref = refOf(hpa, "autoscaling/v2", "HorizontalPodAutoscaler");
  const entries: TimelineEntry[] = [];
  const lastScale = parseTime(hpa.status?.lastScaleTime);

  if (isInWindow(lastScale, window)) {
    entries.push({
      id: `scale:${ref.uid}:${iso(lastScale)}`,
      time: iso(lastScale),
      kind: "scale",
      severity: "info",
      object: ref,
      summary: `Autoscaler ${ref.name} scaled to ${hpa.status?.desiredReplicas ?? "?"} replicas (min ${hpa.spec?.minReplicas ?? 1}, max ${hpa.spec?.maxReplicas ?? "?"})`,
      actor: "horizontal-pod-autoscaler",
      source: "cluster",
    });
  }

  for (const condition of (hpa.status?.conditions ?? []) as RawObject[]) {
    const time = parseTime(condition.lastTransitionTime);

    if (!isInWindow(time, window)) continue;

    const failing =
      (condition.type === "AbleToScale" || condition.type === "ScalingActive") && condition.status === "False";
    const limited = condition.type === "ScalingLimited" && condition.status === "True";

    if (!failing && !limited) continue;

    entries.push({
      id: `condition:${ref.uid}:${condition.type}:${iso(time)}`,
      time: iso(time),
      kind: "scale",
      severity: failing ? "warning" : "info",
      object: ref,
      summary: oneLine(`Autoscaler ${ref.name} ${condition.type} ${condition.status}: ${condition.reason ?? ""}`),
      detail: condition.message ? oneLine(condition.message, 1000) : undefined,
      source: "cluster",
    });
  }

  return entries;
};
