/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { LbReport } from "./analyze";

/** The most the tool says about one object; a report longer than this is cut, saying so. */
export const maxToolText = 8_000;

/**
 * A load balancer's report as the AI chat reads it: the verdict first, then each row with its lines.
 * The rows never carry an ARN, an account or an instance id, so neither does this.
 */
export const describeReportForAi = (report: LbReport, failures: readonly string[] = []): string => {
  const lines = [
    `${report.kind} ${report.namespace}/${report.name}: ${report.verdict.status === "ok" ? "OK" : report.verdict.status.toUpperCase()}: ${report.verdict.text}`,
    ...report.rows.flatMap((row) => [
      `${row.label}: ${row.status && row.status !== "ok" ? `[${row.status}] ` : ""}${row.text}`,
      ...(row.lines ?? []).map(
        (line) => `  - ${line.status && line.status !== "ok" ? `[${line.status}] ` : ""}${line.text}`,
      ),
    ]),
    ...report.related.map(
      (related) =>
        `${related.role} ${related.namespace}/${related.name}: ${related.verdict.status}: ${related.verdict.text}`,
    ),
    ...failures.map((failure) => `Not read: ${failure}`),
  ];
  const text = lines.join("\n");

  return text.length > maxToolText ? `${text.slice(0, maxToolText)}\n(cut: the report is longer)` : text;
};
