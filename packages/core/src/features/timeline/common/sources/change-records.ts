/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeVia } from "../../../change-records/common/change-record";
import { isInWindow } from "../timeline-entry";
import { oneLine, parseTime } from "./objects";

import type { ChangeRecord } from "../../../change-records/common/change-record";
import type { TimelineEntry, TimelineWindow } from "../timeline-entry";

/** A Freelens change record: who changed what, the dry run's verdict and the outcome. */
export const changeRecordEntry = (record: ChangeRecord): TimelineEntry => {
  const agent = record.via.kind === "agent";

  return {
    id: `change:${record.id}`,
    time: record.startedAt,
    kind: "change",
    severity: record.outcome.result === "failed" || record.outcome.result === "conflict" ? "warning" : "info",
    object: {
      apiVersion: record.target.apiVersion,
      kind: record.target.kind,
      namespace: record.target.namespace,
      name: record.target.name,
      uid: record.target.uid,
    },
    summary: oneLine(`${record.summary} — ${record.outcome.result}`),
    detail: [
      `dry run: ${record.dryRun.result}${record.dryRun.message ? ` (${oneLine(record.dryRun.message, 300)})` : ""}`,
      `outcome: ${record.outcome.result}${record.outcome.message ? ` (${oneLine(record.outcome.message, 300)})` : ""}`,
      agent
        ? `via ${describeVia(record.via)}${record.via.tool ? `, tool ${record.via.tool}` : ""}${
            record.approvedBy ? `, approved by ${record.approvedBy}` : ""
          }`
        : "",
      record.diff ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
    actor: `${record.actor.username}${agent ? ` via ${describeVia(record.via)}` : ""}`,
    source: "freelens",
  };
};

export const changeRecordEntries = (
  records: readonly ChangeRecord[],
  window: TimelineWindow,
  isRelated: (record: ChangeRecord) => boolean,
) =>
  records
    .filter((record) => isInWindow(parseTime(record.startedAt), window) && isRelated(record))
    .map(changeRecordEntry);
