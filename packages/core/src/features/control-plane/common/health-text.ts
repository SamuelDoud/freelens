/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { catalogEntry, componentTitles, controlPlaneComponents } from "./catalog";
import { formatMetric, reasonTitles, utcTime } from "./format";

import type { CatalogId } from "./catalog";
import type { HealthReport, MetricReport } from "./summary";

/** The text stays under this size, before the chat's own truncation. */
export const maxHealthTextBytes = 8 * 1024;

const statsLine = (id: CatalogId, report: MetricReport) => {
  const { stats } = report;

  if (!stats) return undefined;

  const value = (number: number) => formatMetric(id, number);

  return `now ${value(stats.current)}; min ${value(stats.min)}, avg ${value(stats.avg)}, p95 ${value(stats.p95)}, max ${value(stats.max)}; ${stats.trend}`;
};

const metricLines = (report: MetricReport): string[] => {
  const entry = catalogEntry(report.id);
  const flag = report.severity ? ` [${report.severity.toUpperCase()}]` : "";
  const title = `${entry.title}${entry.standIn ? " (stand-in)" : ""}`;

  if (entry.kind === "status") {
    const failing = report.failingChecks ?? [];

    return [
      failing.length === 0
        ? `- ${title}: all ${report.checks ?? 0} passing`
        : `- ${title}${flag}: ${failing.length} of ${report.checks ?? failing.length} failing: ${failing
            .map(({ name, message }) => (message ? `${name} (${message})` : name))
            .join(", ")}`,
    ];
  }

  const lines = [`- ${title}${flag}: ${statsLine(report.id, report) ?? "no value in the window"}`];

  if (report.notable) lines.push(`  ${report.notable}`);
  if (report.top && report.top.values.length > 0) {
    lines.push(
      `  top by ${report.top.dimension}: ${report.top.values
        .map(({ label, value }) => `${label} ${formatMetric(report.id, value)}`)
        .join(", ")}`,
    );
  }
  if (report.replicaNote) lines.push(`  from ${report.replicaNote}`);

  return lines;
};

/** Unavailable metrics of a section, one line per reason and message. */
const unavailableLines = (reports: readonly MetricReport[]): string[] => {
  const groups = new Map<string, { titles: string[]; reason: string; message: string }>();

  for (const report of reports) {
    if (!report.unavailable) continue;

    const key = `${report.unavailable.reason}\n${report.unavailable.message}`;
    const group = groups.get(key) ?? {
      titles: [],
      reason: reasonTitles[report.unavailable.reason],
      message: report.unavailable.message,
    };

    group.titles.push(catalogEntry(report.id).title);
    groups.set(key, group);
  }

  return [...groups.values()].map(({ titles, reason, message }) => `- ${titles.join(", ")}: ${reason}. ${message}`);
};

/**
 * The text of `control_plane_health`: the provider by name and region, what the values cover,
 * each source's state, then per component the metrics with data and, in one line per reason, those
 * without. Cut to `maxHealthTextBytes`.
 */
export const formatHealthReport = (report: HealthReport): string => {
  const { provider } = report;
  const lines = [
    `Control plane: ${provider.name} (${provider.badge}${provider.preview ? ", preview" : ""})${provider.region ? `, region ${provider.region}` : ""}. Status: ${report.status}.`,
    report.covered
      ? `Window ${report.window}: ${report.covered.samples} samples from ${utcTime(report.covered.from)} to ${utcTime(report.covered.to)} UTC.`
      : `Window ${report.window}: no samples yet.`,
  ];

  if (report.historyNote) lines.push(report.historyNote);

  lines.push(
    `Sources: ${report.sources
      .map(({ id, state, reason }) => `${id} ${state === "idle" ? "not needed" : state}${reason ? ` (${reason})` : ""}`)
      .join(", ")}.`,
  );

  if (report.notPublished && report.notPublished.length > 0) {
    lines.push(
      `${provider.name} does not publish: ${report.notPublished.map((id) => catalogEntry(id).title).join(", ")}.`,
    );
  }

  for (const component of controlPlaneComponents) {
    const reports = report.metrics.filter(({ id }) => catalogEntry(id).component === component);

    if (reports.length === 0) continue;

    lines.push("", componentTitles[component]);
    lines.push(...reports.filter(({ unavailable }) => !unavailable).flatMap(metricLines));
    lines.push(...unavailableLines(reports));
  }

  if (report.webhooks && report.webhooks.length > 0) {
    lines.push(
      "",
      "Webhook configurations",
      ...report.webhooks
        .slice(0, 20)
        .map(
          ({ name, type, failurePolicy, timeoutSeconds }) =>
            `- ${name} (${type}): failure policy ${failurePolicy}, timeout ${timeoutSeconds} s`,
        ),
    );

    if (report.webhooks.length > 20) lines.push(`- and ${report.webhooks.length - 20} more`);
  }

  const text = lines.join("\n");

  return text.length <= maxHealthTextBytes
    ? text
    : `${text.slice(0, maxHealthTextBytes - 60)}\n… (cut; ask for one component for the rest)`;
};
