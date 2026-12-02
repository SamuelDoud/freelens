/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { raw } from "./shared";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckInputs } from "../finding";

interface Container {
  name: string;
  image?: string;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> };
}

const workloads = ({ deployments, statefulSets, daemonSets }: CheckInputs): KubeObject[] => [
  ...deployments,
  ...statefulSets,
  ...daemonSets,
];

const containersOf = (workload: KubeObject): Container[] => [
  ...(raw(workload).spec?.template?.spec?.initContainers ?? []),
  ...(raw(workload).spec?.template?.spec?.containers ?? []),
];

/** Whether an image names no version: no tag, or the tag latest. A digest pins it whatever the tag. */
export const isUnpinnedImage = (image: string): boolean => {
  if (image.includes("@")) {
    return false;
  }

  const lastPart = image.slice(image.lastIndexOf("/") + 1);
  const tag = lastPart.includes(":") ? lastPart.slice(lastPart.indexOf(":") + 1) : undefined;

  return tag === undefined || tag === "latest";
};

export const hygieneChecks: CheckDefinition[] = [
  {
    id: "workload-unpinned-image",
    title: "Image without a version",
    severity: "info",
    remedy:
      "The image has no tag, or the tag latest, so a pod started tomorrow may run other code than one started today, and a rollback cannot go back. Pin a version tag or a digest.",
    run: (inputs, finding) =>
      workloads(inputs).flatMap((workload) => {
        const unpinned = containersOf(workload).filter(
          (container) => container.image && isUnpinnedImage(container.image),
        );

        return unpinned.length
          ? [finding(workload, unpinned.map((container) => `${container.name}: ${container.image}`).join(", "))]
          : [];
      }),
  },
  {
    id: "workload-no-resources",
    title: "Containers without requests or a memory limit",
    severity: "info",
    remedy:
      "Without requests the scheduler places the pod blind and it is among the first evicted; without a memory limit one container can take the memory of its whole node. Set CPU and memory requests, and a memory limit.",
    run: (inputs, finding) =>
      workloads(inputs).flatMap((workload) => {
        const lacking = containersOf(workload).flatMap((container) => {
          const missing = [
            !container.resources?.requests?.cpu && "CPU request",
            !container.resources?.requests?.memory && "memory request",
            !container.resources?.limits?.memory && "memory limit",
          ].filter(Boolean);

          return missing.length ? [`${container.name} has no ${missing.join(", ")}`] : [];
        });

        return lacking.length ? [finding(workload, lacking.join("; "))] : [];
      }),
  },
];
