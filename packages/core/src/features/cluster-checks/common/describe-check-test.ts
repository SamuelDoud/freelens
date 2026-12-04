/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { findingMessageForModel } from "../../ai-chat/common/cluster-data";

import type { CheckRunStats } from "./all-checks";
import type { CheckDefinition, Finding } from "./finding";

export interface CheckTestReport {
  /** What makes the text invalid; the check did not run when there are any. */
  readonly problems: readonly string[];
  readonly checks: readonly CheckDefinition[];
  /** How many objects of its kinds each check looked at, by check id. */
  readonly objectCounts: ReadonlyMap<string, number>;
  readonly findings: readonly Finding[];
  readonly stats: ReadonlyMap<string, CheckRunStats>;
}

/** A report as plain text, for the AI chat: everything it needs to fix the check, nothing more. */
export const describeCheckTest = (report: CheckTestReport, findingsShown = 15): string => {
  if (report.problems.length) {
    return `The check is not valid. Fix these and test it again:\n${report.problems.map((problem) => `- ${problem}`).join("\n")}`;
  }

  return report.checks
    .map((check) => {
      const findings = report.findings.filter((finding) => finding.checkId === check.id);
      const stats = report.stats.get(check.id);
      const lines = [
        `Check ${check.spec?.name}: valid. Over ${report.objectCounts.get(check.id) ?? 0} objects of its kinds, it gives ${findings.length} findings.`,
        ...findings
          .slice(0, findingsShown)
          .map(
            (finding) =>
              `- ${finding.kind} ${finding.namespace ? `${finding.namespace}/` : ""}${finding.name}: ${findingMessageForModel(finding.kind, finding.message)}`,
          ),
      ];

      if (findings.length > findingsShown) {
        lines.push(`- and ${findings.length - findingsShown} more`);
      }

      if (stats?.errorCount) {
        lines.push(
          `It could not evaluate ${stats.errorCount} objects, which gives no finding for them. Guard the fields that may be absent (has(), .?, orValue). The first errors:`,
          ...stats.errors.map((error) => `- ${error}`),
        );
      }

      return lines.join("\n");
    })
    .join("\n\n");
};
