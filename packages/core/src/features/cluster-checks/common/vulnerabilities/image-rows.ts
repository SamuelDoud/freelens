/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { raw } from "../checks/shared";
import { parseImageReference } from "./image-reference";
import { VulnerabilityIndex, vulnerabilityReportRef } from "./vulnerability-index";

import type { KubeObject } from "@freelensapp/kube-object";

import type { CheckDefinition, CheckInputs } from "../finding";
import type { ImageVulnerabilities } from "./vulnerability-index";

/** One image of the cluster with what its scan found and who runs it. */
export interface ImageRow extends ImageVulnerabilities {
  /** "namespace/Kind/name", sorted. */
  readonly workloads: readonly string[];
}

export interface ImageRowsInputs {
  readonly deployments: readonly KubeObject[];
  readonly statefulSets: readonly KubeObject[];
  readonly daemonSets: readonly KubeObject[];
  readonly cronJobs: readonly KubeObject[];
}

const templateOf = (workload: KubeObject) =>
  workload.kind === "CronJob" ? raw(workload).spec?.jobTemplate?.spec?.template : raw(workload).spec?.template;

/** The images of a workload's pod template, init containers included. */
const imagesOf = (workload: KubeObject): string[] => {
  const spec = templateOf(workload)?.spec ?? {};

  return [...(spec.initContainers ?? []), ...(spec.containers ?? [])].flatMap((container: { image?: string }) =>
    container.image ? [container.image] : [],
  );
};

/**
 * The scanned images, most fixable critical and high vulnerabilities first, each with its workloads.
 * Workloads are found from their pod templates, once per workload and never per pod: a template
 * names the image by digest, or by tag, which the report of the image names too.
 */
export const imageRows = (index: VulnerabilityIndex, workloads: ImageRowsInputs): ImageRow[] => {
  const images = index.images();
  const byKey = new Map(images.map((image) => [image.key, image]));
  const byRef = new Map(images.map((image) => [image.ref, image]));
  const used = new Map<string, Set<string>>();

  for (const workload of [
    ...workloads.deployments,
    ...workloads.statefulSets,
    ...workloads.daemonSets,
    ...workloads.cronJobs,
  ]) {
    for (const reference of imagesOf(workload)) {
      const parsed = parseImageReference(reference);
      const image =
        (parsed.digest && byKey.get(parsed.digest)) || byRef.get(`${parsed.name}:${parsed.tag ?? "latest"}`);

      if (image) {
        const users = used.get(image.key);
        const label = `${workload.metadata.namespace}/${workload.kind}/${workload.metadata.name}`;

        if (users) users.add(label);
        else used.set(image.key, new Set([label]));
      }
    }
  }

  return images
    .map((image) => ({
      ...image,
      workloads: [...new Set([...image.reportedWorkloads, ...(used.get(image.key) ?? [])])].sort(),
    }))
    .sort(
      (a, b) =>
        b.fixable.critical - a.fixable.critical ||
        b.fixable.high - a.fixable.high ||
        b.counts.critical - a.counts.critical ||
        a.image.localeCompare(b.image),
    );
};

/** The index of this window's cluster: one per cluster frame, kept as long as it runs. */
export const clusterVulnerabilityIndex = new VulnerabilityIndex();

const workloadsShown = 10;

const describeWorkloads = (workloads: readonly string[]) =>
  workloads.length === 0
    ? "no workload found"
    : `${workloads.slice(0, workloadsShown).join(", ")}${workloads.length > workloadsShown ? ` and ${workloads.length - workloadsShown} more` : ""}`;

/** What an AI that explains the finding needs: the counts and the top fixable vulnerabilities, never the report. */
export const describeImage = (row: ImageRow): string =>
  [
    `Image ${row.image}${row.digest ? ` (${row.digest})` : ""}, scanned ${row.scannedAt ?? "at an unknown time"}.`,
    `Found: ${row.counts.critical} critical, ${row.counts.high} high, ${row.counts.medium} medium, ${row.counts.low} low. Fixable: ${row.fixable.critical} critical, ${row.fixable.high} high.`,
    `Used by ${row.workloads.length} workloads: ${describeWorkloads(row.workloads)}.`,
    "Top fixable vulnerabilities:",
    ...row.top.map(
      (vulnerability) =>
        `- ${vulnerability.id} ${vulnerability.severity} in ${vulnerability.package} ${vulnerability.installedVersion}, fixed in ${vulnerability.fixedVersion}: ${vulnerability.title}`,
    ),
  ].join("\n");

export const vulnerabilityChecks: CheckDefinition[] = [
  {
    id: "image-fixable-critical-vulnerabilities",
    title: "Image with fixable critical vulnerabilities",
    severity: "critical",
    remedy:
      "The cluster's vulnerability scanner found critical vulnerabilities in this image that a newer version of the affected packages fixes. Rebuild the image on an updated base image, or move to a newer release of the software, and roll the workloads listed. The finding is one per image, however many pods run it.",
    reads: [vulnerabilityReportRef],
    pageOnly: true,
    run: (inputs: CheckInputs, finding) => {
      clusterVulnerabilityIndex.update(inputs.objectsOf?.(vulnerabilityReportRef) ?? []);

      return imageRows(clusterVulnerabilityIndex, inputs)
        .filter((row) => row.fixable.critical > 0)
        .map((row) =>
          finding(
            row.report,
            `${row.image}: ${row.fixable.critical} critical and ${row.fixable.high} high vulnerabilities have a fix, in ${row.workloads.length} workloads`,
            undefined,
            `${row.key} ${row.fixable.critical}/${row.fixable.high}: ${describeWorkloads(row.workloads)}`,
            describeImage(row),
          ),
        );
    },
  },
];
