/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { isInWindow } from "../timeline-entry";
import { iso, parseTime } from "./objects";

import type { RawObject } from "../raw-object";
import type { TimelineEntry, TimelineSeverity, TimelineWindow } from "../timeline-entry";

/** The kind and apiVersion the timeline gives a Helm release, which is no Kubernetes object. */
export const helmReleaseRef = { apiVersion: "helm.sh/v3", kind: "HelmRelease" } as const;

/** The release a workload was installed by, from the labels and annotations Helm puts on it. */
export const helmReleaseOf = (object: RawObject) => {
  const annotations = object.metadata?.annotations ?? {};
  const name = annotations["meta.helm.sh/release-name"];

  return typeof name === "string" && name
    ? { name, namespace: String(annotations["meta.helm.sh/release-namespace"] ?? object.metadata?.namespace ?? "") }
    : undefined;
};

const severityOf = (status: string): TimelineSeverity => (status === "failed" ? "warning" : "info");

/**
 * The revisions of Helm releases in the window, from the labels of the Secrets Helm keeps them in:
 * the release payload is not read here.
 */
export const helmRevisionEntries = (secrets: readonly RawObject[], window: TimelineWindow): TimelineEntry[] =>
  secrets.flatMap((secret): TimelineEntry[] => {
    const labels = secret.metadata?.labels ?? {};

    if (labels.owner !== "helm" || !labels.name) return [];

    const created = parseTime(secret.metadata?.creationTimestamp);

    if (!isInWindow(created, window)) return [];

    const status = String(labels.status ?? "unknown");
    const revision = String(labels.version ?? "?");
    const namespace = secret.metadata?.namespace;
    const modified = Number(labels.modifiedAt) * 1000;

    return [
      {
        id: `helm:${namespace}/${labels.name}:${revision}`,
        time: iso(created),
        kind: "helm",
        severity: severityOf(status),
        object: { ...helmReleaseRef, namespace, name: labels.name },
        summary: `Helm release ${labels.name} revision ${revision}: ${status}`,
        detail: Number.isFinite(modified) && modified > 0 ? `${status} since ${iso(modified)}` : undefined,
        source: "cluster",
      },
    ];
  });

/** The name of the Secret that holds a release's revision. */
export const helmSecretName = (release: string, revision: number | string) =>
  `sh.helm.release.v1.${release}.v${revision}`;
