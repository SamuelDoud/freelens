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
  securityContext?: { privileged?: boolean };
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
  {
    id: "workload-privileged",
    title: "Privileged containers",
    severity: "info",
    remedy:
      "A privileged container has nearly the powers of the node's root user, so a flaw in it is a flaw of the node. Charts often default to it for convenience. Drop it unless the workload manages the node itself, and prefer the specific capabilities it needs.",
    run: (inputs, finding) =>
      workloads(inputs).flatMap((workload) => {
        if (workload.metadata.namespace === "kube-system") {
          return [];
        }

        const privileged = containersOf(workload).filter((container) => container.securityContext?.privileged === true);

        return privileged.length
          ? [finding(workload, `Privileged: ${privileged.map((container) => container.name).join(", ")}`)]
          : [];
      }),
  },
  {
    id: "workload-host-access",
    title: "Host network, PID or paths",
    severity: "info",
    remedy:
      "The pods share the node's network or process namespace, or mount a directory of the node, which exposes the node to whatever runs in them and ties the workload to the node. Charts often default to it. Use a Service, a PersistentVolume or a ConfigMap instead unless the workload needs the node.",
    run: (inputs, finding) =>
      workloads(inputs).flatMap((workload) => {
        const spec = raw(workload).spec?.template?.spec ?? {};

        if (workload.metadata.namespace === "kube-system") {
          return [];
        }

        const found = [
          spec.hostNetwork && "hostNetwork",
          spec.hostPID && "hostPID",
          spec.hostIPC && "hostIPC",
          ...((spec.volumes ?? []) as { name: string; hostPath?: { path: string } }[])
            .filter((volume) => volume.hostPath)
            .map((volume) => `hostPath ${volume.hostPath?.path}`),
        ].filter(Boolean);

        return found.length ? [finding(workload, found.join(", "))] : [];
      }),
  },
];
