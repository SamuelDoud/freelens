/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalog } from "../common/catalog";
import { metricViewOf, overallStatus } from "./engine/build-view";

import type { ControlPlaneStatus, HealthState } from "../common/summary";
import type { ControlPlaneMonitor } from "./engine/monitor";

/** Samples younger than this still colour the status; older ones leave it to the probe. */
const freshMs = 5 * 60_000;

/** The last overall p99 latency and error ratio the page sampled. */
export const latestOf = (monitor: ControlPlaneMonitor): ControlPlaneStatus["latest"] => {
  const at = monitor.store.lastTime();
  const total = (id: "apiserver.latencyP99" | "apiserver.errorRatio") => metricViewOf(monitor, id).latest;

  return at === undefined
    ? undefined
    : {
        at,
        ...(total("apiserver.latencyP99") !== undefined ? { latencyP99: total("apiserver.latencyP99") } : {}),
        ...(total("apiserver.errorRatio") !== undefined ? { errorRatio: total("apiserver.errorRatio") } : {}),
      };
};

/** Recent samples decide when there are any; otherwise whether `/readyz` answered 200. */
export const statusFrom = (
  readyz: ControlPlaneStatus["readyz"],
  monitor: ControlPlaneMonitor | undefined,
  now = Date.now(),
): HealthState => {
  const sampledAt = monitor?.store.lastTime();

  if (monitor && sampledAt !== undefined && now - sampledAt < freshMs) {
    const sampled = overallStatus(catalog.map(({ id }) => metricViewOf(monitor, id)));

    if (sampled !== "unknown") return sampled;
  }

  if (!readyz) return "unknown";
  if (readyz.error) return "unknown";

  return readyz.ok ? "healthy" : "critical";
};
