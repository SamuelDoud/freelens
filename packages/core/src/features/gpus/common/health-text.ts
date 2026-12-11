/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { nodeOfReading, podsOfReading } from "./attribution";
import { busyPercent, fbTotalOf, formatGpuMetric, formatGpuValue, gpuCatalogEntry, throttleReasonsOf } from "./catalog";
import { exporterOfVendor } from "./exporters";
import { gpuVendorNames, requestsText } from "./resources";
import { gpuReasonTitles, gpuSourceTitles } from "./view";
import { xidText } from "./xid";

import type { GpuIndex, GpuPod } from "./attribution";
import type { GpuReading } from "./readings";
import type { GpuSignals, GpuView } from "./view";

export interface GpuHealthScope {
  readonly node?: string;
  readonly namespace?: string;
  readonly pod?: string;
}

export interface GpuHealthFinding {
  readonly checkId: string;
  readonly severity: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly message: string;
  /** The check's title, to group its findings under. */
  readonly title?: string;
}

export interface GpuHealthInput {
  readonly index: GpuIndex;
  readonly scope: GpuHealthScope;
  readonly view?: GpuView;
  readonly signals?: GpuSignals;
  readonly findings: readonly GpuHealthFinding[];
  readonly podsLoaded: boolean;
}

/** The text stays under this many characters: a large fleet is summarized, never listed. */
export const maxHealthChars = 8_000;
const maxGpus = 20;
const maxListed = 20;
/** Findings listed per check: the count says how many more there are. */
const perCheck = 5;

const podName = (pod: { namespace: string; name: string }) => `${pod.namespace}/${pod.name}`;

const readingLine = (index: GpuIndex, reading: GpuReading, pods: readonly GpuPod[]) => {
  const { values } = reading;
  const busy = busyPercent(values);
  const total = fbTotalOf(values);
  const parts = [
    busy !== undefined ? `busy ${formatGpuValue("percent", busy)}` : undefined,
    values.fbUsed !== undefined
      ? `memory ${formatGpuValue("bytes", values.fbUsed)}${total ? ` of ${formatGpuValue("bytes", total)}` : ""}`
      : undefined,
    values.temp !== undefined ? formatGpuMetric("temp", values.temp) : undefined,
    values.power !== undefined
      ? `${formatGpuMetric("power", values.power)}${values.powerLimit !== undefined ? ` of ${formatGpuMetric("powerLimit", values.powerLimit)}` : ""}`
      : undefined,
    values.smClock !== undefined ? `SM ${formatGpuMetric("smClock", values.smClock)}` : undefined,
    ...throttleReasonsOf(values.throttleReasons).map((reason) => `throttled: ${reason}`),
    (values.xid ?? 0) > 0 ? `last ${xidText(values.xid!)}` : undefined,
    (values.eccDbe ?? 0) > 0 ? `${values.eccDbe} uncorrectable ECC errors since the driver loaded` : undefined,
    (values.rowRemapFailed ?? 0) > 0 ? "row remap failed" : undefined,
    (values.retiredPending ?? 0) > 0 ? "memory retirement waiting for a reset" : undefined,
  ].filter(Boolean);
  const name = [
    nodeOfReading(index, reading) ?? reading.node ?? "?",
    reading.index !== undefined ? `GPU ${reading.index}` : "GPU",
    reading.mig ? `MIG ${reading.mig.profile ?? reading.mig.instance}` : undefined,
    reading.model ? `(${reading.model})` : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return `- ${name}: ${parts.join(", ") || "no values"}; pods: ${pods.map(podName).join(", ") || "none known"}`;
};

/** How bad a reading looks, to list the worst first. */
const badness = (reading: GpuReading) =>
  ((reading.values.xid ?? 0) > 0 ? 100 : 0) +
  ((reading.values.eccDbe ?? 0) > 0 || (reading.values.rowRemapFailed ?? 0) > 0 ? 100 : 0) +
  throttleReasonsOf(reading.values.throttleReasons).length * 10 +
  (reading.values.temp ?? 0) / 10;

/** What `gpu_health` answers: the cluster's GPUs as text, bounded, for an AI model. */
export const formatGpuHealth = ({ index, scope, view, signals, findings, podsLoaded }: GpuHealthInput): string => {
  const lines: string[] = [];
  const inScopePod = (pod: { namespace: string; name: string; node?: string }) =>
    (!scope.namespace || pod.namespace === scope.namespace) &&
    (!scope.pod || pod.name === scope.pod) &&
    (!scope.node || pod.node === scope.node);
  const nodes = [...index.nodes.values()].filter(({ name }) => !scope.node || name === scope.node);

  if (scope.node && nodes.length === 0) {
    return `${scope.node} is not a node with GPUs. The GPU nodes are: ${[...index.nodes.keys()].slice(0, 50).join(", ")}.`;
  }

  const gpus = nodes.reduce((sum, { gpus: count }) => sum + count, 0);
  const models = new Map<string, number>();

  for (const node of nodes) {
    const model = node.model ?? node.vendors.map((vendor) => gpuVendorNames[vendor]).join("/");

    models.set(model, (models.get(model) ?? 0) + node.gpus);
  }

  const allPods = [...index.podsByNode.values()].flat();
  const scopedPods = allPods.filter(inScopePod);
  const allocated = allPods
    .filter(({ node }) => !scope.node || node === scope.node)
    .reduce((sum, { devices }) => sum + devices, 0);

  lines.push(
    `GPUs: ${gpus} on ${nodes.length} node${nodes.length === 1 ? "" : "s"} (${[...models].map(([model, count]) => `${count} × ${model}`).join(", ")}).`,
    `Allocated to pods: ${allocated} of ${gpus}. Pods holding GPUs${scope.namespace ? ` in ${scope.namespace}` : ""}: ${scopedPods.length}.${podsLoaded ? "" : " (The pods are not loaded in this window yet: pod counts may be low.)"}`,
  );

  const unhealthy = nodes.filter(({ unhealthy: count }) => count > 0);

  if (unhealthy.length > 0) {
    lines.push(`Unhealthy devices: ${unhealthy.map(({ name, unhealthy: count }) => `${name} ${count}`).join(", ")}.`);
  }

  if (view) {
    lines.push(
      `Sources: ${view.sources
        .map((source) =>
          source.state === "available"
            ? `${gpuSourceTitles[source.id]} available`
            : `${gpuSourceTitles[source.id]} ${source.state}${source.unavailable ? ` (${gpuReasonTitles[source.unavailable.reason]}: ${source.unavailable.message})` : ""}`,
        )
        .join("; ")}.`,
    );
  } else {
    lines.push("Sources: no GPU metrics were read.");
  }

  const fleet = view?.fleet;

  if (fleet && !scope.node && !scope.namespace && !scope.pod) {
    lines.push(
      `Fleet now (${fleet.source}${fleet.nodesSampled !== undefined ? `, ${fleet.nodesSampled} nodes sampled` : ""}): ${[
        fleet.busyAvg !== undefined ? `busy average ${formatGpuValue("percent", fleet.busyAvg)}` : undefined,
        fleet.busyP95 !== undefined ? `p95 ${formatGpuValue("percent", fleet.busyP95)}` : undefined,
        fleet.fbUsed !== undefined
          ? `memory ${formatGpuValue("bytes", fleet.fbUsed)}${fleet.fbTotal ? ` of ${formatGpuValue("bytes", fleet.fbTotal)}` : ""}`
          : undefined,
        fleet.tempMax !== undefined ? `hottest ${formatGpuValue("celsius", fleet.tempMax)}` : undefined,
        fleet.power !== undefined ? `power ${formatGpuValue("watts", fleet.power)}` : undefined,
      ]
        .filter(Boolean)
        .join(", ")}.`,
    );
  }

  if (view?.liveSource) {
    const notCollected = (["eccDbe", "throttleReasons", "powerLimit"] as const).filter((id) =>
      view.missing.includes(id),
    );

    if (notCollected.length > 0) {
      lines.push(
        `Not collected by the exporter, so unknown (not healthy): ${notCollected.map((id) => gpuCatalogEntry(id).title).join(", ")}.`,
      );
    }

    if (view.missing.includes("xid")) lines.push("XID: none reported since the exporter started.");
  }

  const scopedFindings = findings.filter((finding) =>
    finding.kind === "Node"
      ? !scope.namespace && !scope.pod && (!scope.node || finding.name === scope.node)
      : inScopePod({ namespace: finding.namespace ?? "", name: finding.name }),
  );

  if (scopedFindings.length > 0) {
    const byCheck = new Map<string, GpuHealthFinding[]>();

    for (const finding of scopedFindings) {
      byCheck.set(finding.checkId, [...(byCheck.get(finding.checkId) ?? []), finding]);
    }

    lines.push(`Findings of the GPU checks, by check: ${scopedFindings.length}`);

    for (const [checkId, each] of byCheck) {
      lines.push(`- ${each[0].title ?? checkId}: ${each.length}`);

      for (const finding of each.slice(0, perCheck)) {
        const object = finding.namespace ? `${finding.namespace}/${finding.name}` : finding.name;

        lines.push(`  - [${finding.severity}] ${finding.kind} ${object}: ${finding.message}`);
      }

      if (each.length > perCheck) lines.push(`  - and ${each.length - perCheck} more`);
    }
  } else {
    lines.push("Findings of the GPU checks: none.");
  }

  const readings = (view?.readings ?? []).filter((reading) => {
    const node = nodeOfReading(index, reading);

    if (scope.node && node !== scope.node) return false;
    if (scope.namespace || scope.pod) return podsOfReading(index, node, reading).some(inScopePod);

    return true;
  });

  if (readings.length > 0) {
    const limit = scope.node || scope.namespace || scope.pod ? maxGpus : maxGpus / 2;
    const worst = readings.toSorted((left, right) => badness(right) - badness(left)).slice(0, limit);

    lines.push(
      `GPUs now${readings.length > worst.length ? ` (the ${worst.length} worst of ${readings.length})` : ""}:`,
    );

    for (const reading of worst) {
      lines.push(readingLine(index, reading, podsOfReading(index, nodeOfReading(index, reading), reading)));
    }
  }

  if (signals) {
    const unanswered = signals.notCollected.filter((kind) => kind !== "xid" || !signals.xid);

    if (unanswered.length > 0) {
      lines.push(
        `Checks that could not run: ${unanswered.join(", ")}${signals.source === "prometheus" ? " (the exporter does not collect what they need)" : " (they need the cluster's Prometheus scraping the exporter)"}.`,
      );
    }

    if (signals.idle) {
      lines.push(
        `Idle means under ${signals.idleSettings.thresholdPercent} % for ${signals.idleSettings.windowMinutes} min.`,
      );
    }
  } else if (!scope.node && !scope.pod) {
    lines.push(
      "The checks' GPU metrics were not read: the checks are not running in this window, or there is no source.",
    );
  }

  const pending = index.pending.filter((pod) => inScopePod(pod));

  if (pending.length > 0 && !scope.node) {
    lines.push(`Pods waiting for GPUs: ${pending.length}`);

    for (const pod of pending.slice(0, maxListed)) {
      const condition = (pod.pod.status?.conditions as { type: string; message?: string }[] | undefined)?.find(
        ({ type }) => type === "PodScheduled",
      );

      lines.push(
        `- ${podName(pod)} asks for ${requestsText(pod.requests)}${condition?.message ? `: ${condition.message.slice(0, 200)}` : ""}`,
      );
    }
  }

  const unmonitored = nodes.filter(
    (node) => node.vendors.some((vendor) => exporterOfVendor(vendor)) && !index.exporters.has(node.name),
  );

  if (unmonitored.length > 0 && podsLoaded) {
    lines.push(
      `GPU nodes without a running metrics exporter: ${unmonitored.length} (${unmonitored
        .slice(0, 10)
        .map(({ name }) => name)
        .join(", ")}${unmonitored.length > 10 ? ", …" : ""}).`,
    );
  }

  if (view?.podMapping === "absent" && readings.length > 0) {
    lines.push(
      "The exporter does not label GPUs with pods: per-pod use is known only where one pod holds a whole node.",
    );
  }

  const text = lines.join("\n");

  return text.length > maxHealthChars ? `${text.slice(0, maxHealthChars - 20)}\n… (cut to fit)` : text;
};
