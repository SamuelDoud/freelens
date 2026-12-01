/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { conditionOf } from "./shared";

import type { CheckDefinition } from "../finding";

const pressureConditions = ["MemoryPressure", "DiskPressure", "PIDPressure", "NetworkUnavailable"];

export const nodeChecks: CheckDefinition[] = [
  {
    id: "node-not-ready",
    title: "Node not ready",
    severity: "critical",
    remedy:
      "The node's kubelet does not report it ready: pods there may be lost or not started. Check the kubelet and the node's network.",
    run: ({ nodes }, finding) =>
      nodes.flatMap((node) => {
        const ready = conditionOf(node, "Ready");

        return ready && ready.status !== "True" ? [finding(node, ready.message || `Ready is ${ready.status}`)] : [];
      }),
  },
  {
    id: "node-pressure",
    title: "Node under pressure",
    severity: "warning",
    remedy:
      "The node is short of memory, disk or process IDs, or has no network: the kubelet evicts pods and takes no new ones until it recovers.",
    run: ({ nodes }, finding) =>
      nodes.flatMap((node) =>
        pressureConditions.flatMap((type) => {
          const condition = conditionOf(node, type);

          return condition?.status === "True"
            ? [finding(node, `${type}: ${condition.message || condition.reason || "True"}`)]
            : [];
        }),
      ),
  },
];
