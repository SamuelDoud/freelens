/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * What a suggested fix may change. The model writes a patch; Freelens does not trust it to stay
 * within the problem it analysed, so a patch is offered only when every path it touches is one of
 * the few that fix capacity, scheduling and health problems. Anything that widens what a workload
 * may do (its security context, volumes, command, environment, service account) is refused, even
 * when it would be right: the user makes that change themselves.
 */

/** The kinds a patch may change: workloads and the objects that size and protect them. */
export const patchableKinds: readonly string[] = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "CronJob",
  "HorizontalPodAutoscaler",
  "PodDisruptionBudget",
  "PersistentVolumeClaim",
];

export const isPatchableKind = (kind: string) => patchableKinds.includes(kind);

export interface FixAssessment {
  readonly verdict: "ok" | "flag" | "refuse";
  /** The paths of the patch that are not allowed */
  readonly refused: readonly string[];
  /** What the user should look at twice before approving */
  readonly flags: readonly string[];
}

type Rule = true | "containers" | "probe" | { readonly [key: string]: Rule };

const probe: Rule = "probe";
const container: { readonly [key: string]: Rule } = {
  name: true,
  image: true,
  imagePullPolicy: true,
  resources: true,
  livenessProbe: probe,
  readinessProbe: probe,
  startupProbe: probe,
};
const podSpec: Rule = {
  containers: "containers",
  nodeSelector: true,
  affinity: true,
  topologySpreadConstraints: true,
  tolerations: true,
  priorityClassName: true,
  terminationGracePeriodSeconds: true,
};
const workload: Rule = {
  spec: {
    replicas: true,
    strategy: true,
    updateStrategy: true,
    minReadySeconds: true,
    template: { spec: podSpec },
  },
};
const rules: Readonly<Record<string, Rule>> = {
  Deployment: workload,
  StatefulSet: workload,
  DaemonSet: workload,
  ReplicaSet: workload,
  CronJob: { spec: { jobTemplate: { spec: { template: { spec: podSpec } } } } },
  HorizontalPodAutoscaler: { spec: { minReplicas: true, maxReplicas: true, metrics: true, behavior: true } },
  PodDisruptionBudget: { spec: { minAvailable: true, maxUnavailable: true } },
  PersistentVolumeClaim: { spec: { resources: { requests: { storage: true } } } },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A strategic merge patch directive (`$patch`, `$retainKeys`, `$setElementOrder/…`) can delete or reorder what the rule did not name. */
const isDirective = (key: string) => key.startsWith("$");

const scanDirectives = (value: unknown, path: string, refused: string[]) => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanDirectives(item, `${path}[${index}]`, refused));
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (isDirective(key)) {
        refused.push(`${path}.${key}`);
      } else {
        scanDirectives(child, `${path}.${key}`, refused);
      }
    }
  }
};

const walk = (value: unknown, rule: Rule, path: string, refused: string[]) => {
  // Null removes the field the rule named: allowed, and nothing below it.
  if (value === null) {
    return;
  }

  if (rule === true) {
    scanDirectives(value, path, refused);

    return;
  }

  if (rule === "containers") {
    if (!Array.isArray(value)) {
      refused.push(path);

      return;
    }

    value.forEach((item, index) => {
      const name = isRecord(item) && typeof item.name === "string" ? item.name : undefined;
      const at = `${path}[${name ?? index}]`;

      if (!isRecord(item) || name === undefined) {
        refused.push(at);

        return;
      }

      walk(item, container, at, refused);
    });

    return;
  }

  if (rule === "probe") {
    if (!isRecord(value)) {
      refused.push(path);

      return;
    }

    for (const [key, child] of Object.entries(value)) {
      if (key === "exec" && child !== null) {
        refused.push(`${path}.exec`);
      } else {
        walk(child, true, `${path}.${key}`, refused);
      }
    }

    return;
  }

  if (!isRecord(value)) {
    refused.push(path);

    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const childRule = isDirective(key) ? undefined : rule[key];

    if (childRule === undefined) {
      refused.push(path ? `${path}.${key}` : key);
    } else {
      walk(child, childRule, path ? `${path}.${key}` : key, refused);
    }
  }
};

const podSpecOf = (kind: string, patch: Record<string, unknown>): Record<string, unknown> | undefined => {
  const template = (...keys: string[]) =>
    keys.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), patch);
  const spec =
    kind === "CronJob"
      ? template("spec", "jobTemplate", "spec", "template", "spec")
      : template("spec", "template", "spec");

  return isRecord(spec) ? spec : undefined;
};

const repositoryOf = (image: string) => image.replace(/@.*$/, "").replace(/:[^:/]*$/, "");
const hasTag = (image: string) => /:[^:/]+$/.test(image.replace(/@.*$/, ""));

const imageFlags = (spec: Record<string, unknown>, currentImages: Readonly<Record<string, string>>) => {
  const flags: string[] = [];

  for (const item of Array.isArray(spec.containers) ? spec.containers : []) {
    if (!isRecord(item) || typeof item.image !== "string") {
      continue;
    }

    const name = typeof item.name === "string" ? item.name : "?";
    const old = currentImages[name];
    const notes: string[] = [];

    if (!item.image.includes("@sha256:")) {
      notes.push(!hasTag(item.image) || item.image.endsWith(":latest") ? "an image that is not pinned" : "no digest");
    }

    if (old !== undefined && repositoryOf(old) !== repositoryOf(item.image)) {
      notes.push("another repository");
    }

    flags.push(
      `Changes the image of ${name}${old !== undefined ? ` from ${old}` : ""} to ${item.image}${notes.length ? ` (${notes.join(", ")})` : ""}`,
    );
  }

  return flags;
};

/**
 * Checks a patch of an object of `kind` against the allowed paths. `currentImages` are the images
 * of the object's containers by name, to say what an image change replaces.
 */
export function assessPatch(
  kind: string,
  patch: Record<string, unknown>,
  currentImages: Readonly<Record<string, string>> = {},
): FixAssessment {
  const rule = rules[kind];

  if (!rule) {
    return { verdict: "refuse", refused: [`a ${kind}`], flags: [] };
  }

  const refused: string[] = [];

  walk(patch, rule, "", refused);

  if (refused.length) {
    return { verdict: "refuse", refused: [...new Set(refused)], flags: [] };
  }

  const flags: string[] = [];
  const spec = podSpecOf(kind, patch);

  if (spec) {
    flags.push(...imageFlags(spec, currentImages));

    if (spec.tolerations !== undefined && spec.tolerations !== null)
      flags.push("Changes the tolerations: where pods may run");
    if (typeof spec.priorityClassName === "string") flags.push("Changes the priority class");
  }

  const top = isRecord(patch.spec) ? patch.spec : undefined;

  if (top?.replicas === 0 || top?.maxReplicas === 0) flags.push("Scales to zero replicas");

  return { verdict: flags.length ? "flag" : "ok", refused: [], flags };
}

/** The images of the containers of a workload as the cluster holds it, by container name. */
export function currentImagesOf(object: unknown): Record<string, string> {
  const spec = isRecord(object) ? object.spec : undefined;
  const pod = isRecord(spec)
    ? isRecord(spec.template)
      ? spec.template.spec
      : isRecord(spec.jobTemplate)
        ? isRecord(spec.jobTemplate.spec) && isRecord(spec.jobTemplate.spec.template)
          ? spec.jobTemplate.spec.template.spec
          : undefined
        : undefined
    : undefined;
  const images: Record<string, string> = {};

  for (const item of isRecord(pod) && Array.isArray(pod.containers) ? pod.containers : []) {
    if (isRecord(item) && typeof item.name === "string" && typeof item.image === "string") {
      images[item.name] = item.image;
    }
  }

  return images;
}
