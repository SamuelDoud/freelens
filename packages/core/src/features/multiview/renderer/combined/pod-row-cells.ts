/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { containerStatusClassName } from "../../../../renderer/components/workloads-pods/container-status-class-name";
import { getPodResources } from "../../../../renderer/components/workloads-pods/pod-resources";

import type { Pod } from "@freelensapp/kube-object";

import type { PodRowCells, PodRowContainer } from "../../../rows-service/renderer/pods-list/pod-row-item";

const containerDetail = (type: string, status: ReturnType<Pod["getContainerStatuses"]>[number] | undefined): string => {
  const state = status ? (Object.keys(status.state ?? {})[0] ?? "") : "";
  const terminated = status?.state?.terminated;

  return [
    state,
    type === "initContainers" ? "init" : "",
    type === "ephemeralContainers" ? "ephemeral" : "",
    status?.restartCount ? "restarted" : "",
    status?.ready ? "ready" : "",
  ]
    .filter(Boolean)
    .join(", ")
    .concat(terminated ? ` - ${terminated.reason} (exit code: ${terminated.exitCode})` : "");
};

/**
 * A pod as the row the rows service sends for it, so that the Combined Pods
 * list shows it with the columns of the rows list. `id` numbers the row
 * within its cluster.
 */
export function podRowCellsOf(pod: Pod, id: number): PodRowCells {
  const statuses = pod.getContainerStatuses();
  const containers: PodRowContainer[] = pod.getAllContainersWithType().map((container) => {
    const status = statuses.find(({ name }) => name === container.name);

    return [container.name, containerStatusClassName(container, status), containerDetail(container.type, status)];
  });
  const resources = getPodResources(pod);

  return [
    id,
    pod.getName(),
    pod.getNs(),
    containers,
    pod.getRestartsCount(),
    pod.getOwnerRefs().map(({ kind, name }) => [kind, name] as const),
    pod.getNodeName() ?? "",
    pod.getQosClass() ?? "",
    pod.getCreationTimestamp(),
    pod.getStatusMessage(),
    resources.cpuRequest ?? null,
    resources.cpuLimit ?? null,
    resources.memoryRequest ?? null,
    resources.memoryLimit ?? null,
    pod.getStatus(),
  ];
}
