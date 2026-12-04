/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

const maxCharacters = 700;

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What of a workload's spec a model needs to suggest a fix: its replicas, where its pods may run,
 * and each container's image and resources. No environment, command or volume: they can hold
 * credentials, and a fix of them is not the check model's to suggest.
 */
export function summariseWorkloadSpec(object: { readonly spec?: unknown }): string | undefined {
  const spec = isRecord(object.spec) ? object.spec : undefined;
  const pod = isRecord(spec?.template?.spec) ? spec.template.spec : undefined;

  if (!spec || !pod) {
    return undefined;
  }

  const summary = {
    ...(typeof spec.replicas === "number" ? { replicas: spec.replicas } : {}),
    ...(isRecord(pod.nodeSelector) ? { nodeSelector: pod.nodeSelector } : {}),
    ...(pod.affinity ? { affinity: Object.keys(pod.affinity) } : {}),
    ...(Array.isArray(pod.tolerations) ? { tolerations: pod.tolerations.length } : {}),
    containers: (Array.isArray(pod.containers) ? pod.containers : [])
      .filter(isRecord)
      .map((container: Record<string, any>) => ({
        name: container.name,
        image: container.image,
        ...(isRecord(container.resources) ? { resources: container.resources } : {}),
        ...(container.livenessProbe ? { livenessProbe: true } : {}),
        ...(container.readinessProbe ? { readinessProbe: true } : {}),
      })),
  };
  const json = JSON.stringify(summary);

  return json.length > maxCharacters ? `${json.slice(0, maxCharacters)}…` : json;
}
