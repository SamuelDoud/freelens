/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { RawObject } from "./raw-object";

const maxValueLength = 80;

const restartedAtAnnotation = "kubectl.kubernetes.io/restartedAt";

/** Labels the controllers add to a revision's template, which tell revisions apart but change nothing. */
const revisionLabels = ["pod-template-hash", "controller-revision-hash", "pod-template-generation"];

const short = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);

  return text.length > maxValueLength ? `${text.slice(0, maxValueLength - 1)}…` : text;
};

const containersOf = (template: RawObject | undefined): RawObject[] => [
  ...(template?.spec?.initContainers ?? []),
  ...(template?.spec?.containers ?? []),
];

/** What an env variable is, without the value of a Secret: "1", "ConfigMap app/LEVEL", "Secret db/password". */
const describeEnvValue = (variable: RawObject) => {
  const from = variable.valueFrom;

  if (!from) {
    return short(variable.value ?? "");
  }

  if (from.secretKeyRef) return `Secret ${from.secretKeyRef.name}/${from.secretKeyRef.key}`;
  if (from.configMapKeyRef) return `ConfigMap ${from.configMapKeyRef.name}/${from.configMapKeyRef.key}`;
  if (from.fieldRef) return `field ${from.fieldRef.fieldPath}`;
  if (from.resourceFieldRef) return `resource ${from.resourceFieldRef.resource}`;

  return short(from);
};

const describeEnvFrom = (source: RawObject) =>
  `${source.prefix ? `${source.prefix}* ` : ""}${source.configMapRef ? `ConfigMap ${source.configMapRef.name}` : `Secret ${source.secretRef?.name}`}`;

const flatten = (value: unknown, prefix: string, into: Map<string, string>) => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, into);
    }
  } else if (value !== undefined) {
    into.set(prefix, String(value));
  }

  return into;
};

const diffMaps = (label: string, before: Map<string, string>, after: Map<string, string>, lines: string[]) => {
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(key);
    const is = after.get(key);

    if (was === is) continue;

    lines.push(
      was === undefined
        ? `${label} ${key}: + ${is}`
        : is === undefined
          ? `${label} ${key}: − ${was}`
          : `${label} ${key}: ${was} → ${is}`,
    );
  }
};

/** The template without what the lines above already describe, to tell whether anything else changed. */
const remainder = (template: RawObject | undefined) => {
  const copy: RawObject = JSON.parse(JSON.stringify(template ?? {}));

  for (const label of revisionLabels) delete copy.metadata?.labels?.[label];
  delete copy.metadata?.annotations?.[restartedAtAnnotation];

  for (const container of containersOf(copy)) {
    for (const key of ["image", "env", "envFrom", "resources", "command", "args"]) delete container[key];
  }

  return JSON.stringify(copy);
};

/**
 * What changed between two pod templates, one line each: images, env and envFrom references,
 * resources, command and args, a restart; other fields only as "other fields". Secret values never
 * appear: an env variable from a Secret shows the Secret's name and key.
 */
export const diffPodTemplates = (before: RawObject | undefined, after: RawObject | undefined): string[] => {
  const lines: string[] = [];
  const old = new Map(containersOf(before).map((container) => [container.name as string, container]));
  const current = new Map(containersOf(after).map((container) => [container.name as string, container]));

  for (const [name, container] of current) {
    const was = old.get(name);

    if (!was) {
      lines.push(`container ${name}: + ${container.image}`);
      continue;
    }

    if (was.image !== container.image) {
      lines.push(`image ${name}: ${was.image} → ${container.image}`);
    }

    diffMaps(
      `env ${name}`,
      new Map((was.env ?? []).map((variable: RawObject) => [variable.name, describeEnvValue(variable)])),
      new Map((container.env ?? []).map((variable: RawObject) => [variable.name, describeEnvValue(variable)])),
      lines,
    );

    const oldSources = new Set<string>((was.envFrom ?? []).map(describeEnvFrom));
    const newSources = new Set<string>((container.envFrom ?? []).map(describeEnvFrom));

    for (const source of newSources) if (!oldSources.has(source)) lines.push(`envFrom ${name}: + ${source}`);
    for (const source of oldSources) if (!newSources.has(source)) lines.push(`envFrom ${name}: − ${source}`);

    diffMaps(
      `resources ${name}`,
      flatten(was.resources, "", new Map()),
      flatten(container.resources, "", new Map()),
      lines,
    );

    for (const key of ["command", "args"] as const) {
      const wasValue = JSON.stringify(was[key] ?? []);
      const isValue = JSON.stringify(container[key] ?? []);

      if (wasValue !== isValue) {
        lines.push(`${key} ${name}: ${short((was[key] ?? []).join(" "))} → ${short((container[key] ?? []).join(" "))}`);
      }
    }
  }

  for (const name of old.keys()) {
    if (!current.has(name)) lines.push(`container ${name}: removed`);
  }

  const restartedBefore = before?.metadata?.annotations?.[restartedAtAnnotation];
  const restartedAfter = after?.metadata?.annotations?.[restartedAtAnnotation];

  if (restartedAfter && restartedAfter !== restartedBefore) {
    lines.push(`restart requested at ${restartedAfter}`);
  }

  if (before && remainder(before) !== remainder(after)) {
    lines.push("other fields of the pod template changed");
  }

  return lines;
};

/** The images of a template, "api=payments:v2.14, sidecar=envoy:1.30". */
export const imagesOf = (template: RawObject | undefined) =>
  (template?.spec?.containers ?? []).map((container: RawObject) => `${container.name}=${container.image}`).join(", ");

/** The ConfigMaps and Secrets a pod spec refers to: volumes, env, envFrom and projected volumes. */
export const configReferencesOf = (
  podSpec: RawObject | undefined,
): { kind: "ConfigMap" | "Secret"; name: string }[] => {
  const found = new Map<string, { kind: "ConfigMap" | "Secret"; name: string }>();
  const add = (kind: "ConfigMap" | "Secret", name: unknown) => {
    if (typeof name === "string" && name) found.set(`${kind}/${name}`, { kind, name });
  };

  for (const volume of podSpec?.volumes ?? []) {
    add("ConfigMap", volume.configMap?.name);
    add("Secret", volume.secret?.secretName);

    for (const source of volume.projected?.sources ?? []) {
      add("ConfigMap", source.configMap?.name);
      add("Secret", source.secret?.name);
    }
  }

  for (const container of [...(podSpec?.initContainers ?? []), ...(podSpec?.containers ?? [])]) {
    for (const source of container.envFrom ?? []) {
      add("ConfigMap", source.configMapRef?.name);
      add("Secret", source.secretRef?.name);
    }

    for (const variable of container.env ?? []) {
      add("ConfigMap", variable.valueFrom?.configMapKeyRef?.name);
      add("Secret", variable.valueFrom?.secretKeyRef?.name);
    }
  }

  for (const secret of podSpec?.imagePullSecrets ?? []) add("Secret", secret.name);

  return [...found.values()];
};
