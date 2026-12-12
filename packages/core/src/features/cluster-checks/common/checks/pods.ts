/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ageMs, conditionOf, formatAgo, hours, minutes, raw } from "./shared";

import type { CheckDefinition, Finding } from "../finding";

/** The reasons a container waits that it will not get out of by itself. */
const failingWaitReasons = new Set([
  "CrashLoopBackOff",
  "ImagePullBackOff",
  "ErrImagePull",
  "InvalidImageName",
  "CreateContainerConfigError",
  "CreateContainerError",
  "RunContainerError",
]);

interface ContainerStatus {
  name: string;
  ready?: boolean;
  state?: { waiting?: { reason?: string; message?: string } };
  lastState?: { terminated?: { reason?: string; exitCode?: number; finishedAt?: string } };
}

const containerStatusesOf = (status: any): ContainerStatus[] => [
  ...((status?.initContainerStatuses as ContainerStatus[] | undefined) ?? []),
  ...((status?.containerStatuses as ContainerStatus[] | undefined) ?? []),
];

export const podChecks: CheckDefinition[] = [
  {
    id: "pod-container-failing",
    title: "Container cannot start",
    severity: "critical",
    remedy:
      "The container crashes as it starts, or its image cannot be pulled. Read its logs and events: a wrong image name or tag, a missing pull secret, a missing ConfigMap or Secret, or a crash in the program.",
    run: ({ pods }, finding) =>
      pods.flatMap((pod) =>
        containerStatusesOf(raw(pod).status).flatMap(({ name, state }): Finding[] => {
          const reason = state?.waiting?.reason;

          return reason && failingWaitReasons.has(reason)
            ? [
                finding(
                  pod,
                  `Container ${name}: ${reason}${state?.waiting?.message ? `: ${state.waiting.message}` : ""}`,
                ),
              ]
            : [];
        }),
      ),
  },
  {
    id: "pod-unschedulable",
    title: "Pod cannot be scheduled",
    severity: "warning",
    remedy:
      "No node can take the pod: not enough CPU or memory, a node selector or affinity no node matches, a taint without a toleration, or a volume no node can reach.",
    run: ({ pods }, finding) =>
      pods.flatMap((pod) => {
        const scheduled = conditionOf(pod, "PodScheduled");

        return raw(pod).status?.phase === "Pending" && scheduled?.status === "False"
          ? [finding(pod, scheduled.message || scheduled.reason || "Not scheduled")]
          : [];
      }),
  },
  {
    id: "pod-not-ready",
    title: "Pod running but not ready",
    severity: "warning",
    remedy:
      "A container of the pod fails its readiness probe, so its Services send it no traffic. Check the probe and the container's logs.",
    // `now` is read only for a pod that is not ready, so that the checks run again with the clock
    // only while there is one.
    run: (inputs, finding) =>
      inputs.pods.flatMap((pod) => {
        const status = raw(pod).status;
        const ready = conditionOf(pod, "Ready");

        if (
          status?.phase !== "Running" ||
          ready?.status !== "False" ||
          ageMs(ready.lastTransitionTime, inputs.now) < minutes(5)
        ) {
          return [];
        }

        const notReady = containerStatusesOf(status)
          .filter((container) => container.ready === false)
          .map((container) => container.name);

        return [finding(pod, `Not ready for over 5 minutes${notReady.length ? `: ${notReady.join(", ")}` : ""}`)];
      }),
  },
  {
    id: "pod-oom-killed",
    title: "Container ran out of memory",
    severity: "warning",
    remedy:
      "The kernel killed the container for using more memory than its limit. Raise the memory limit, or find what makes it grow.",
    // Kubernetes keeps a container's last termination until its next one, so an old OOM would show
    // for weeks: only one of the last day counts, which also lets a raised limit prove itself.
    run: (inputs, finding) =>
      inputs.pods.flatMap((pod) =>
        containerStatusesOf(raw(pod).status).flatMap(({ name, lastState }): Finding[] => {
          const terminated = lastState?.terminated;

          if (terminated?.reason !== "OOMKilled") {
            return [];
          }

          const age = ageMs(terminated.finishedAt, inputs.now);

          return terminated.finishedAt && age <= hours(24)
            ? [
                finding(
                  pod,
                  `Container ${name} was killed for running out of memory ${formatAgo(age)}`,
                  undefined,
                  `${name} ${terminated.finishedAt}`,
                ),
              ]
            : [];
        }),
      ),
  },
];
