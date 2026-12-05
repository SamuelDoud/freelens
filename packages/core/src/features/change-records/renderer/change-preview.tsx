/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { Icon } from "@freelensapp/icon";
import { cssNames } from "@freelensapp/utilities";
import { describeDryRun, describeLock } from "../common/describe";
import styles from "./change-records.module.scss";

import type { PreparedChange } from "./change-pipeline";

/** A unified diff, its added and removed lines coloured. */
export const DiffView = ({ diff, testId }: { diff: string; testId?: string }) => (
  <pre className={styles.diff} data-testid={testId}>
    {diff.split("\n").map((line, index) => (
      <div
        key={index}
        className={cssNames({
          [styles.added]: line.startsWith("+"),
          [styles.removed]: line.startsWith("-"),
          [styles.hunk]: line.startsWith("@@"),
        })}
      >
        {line || " "}
      </div>
    ))}
  </pre>
);

const dryRunIcon = { allowed: "verified", denied: "block", unavailable: "help_outline", skipped: "remove" } as const;

/**
 * What a change will do, for its confirmation: who holds a lock on it, whether it changed since it
 * was seen, what admission said in the dry run, and the diff.
 */
export const ChangePreview = ({ prepared }: { prepared: PreparedChange }) => (
  <div className={styles.preview} data-testid="change-preview">
    {prepared.locks.map((lock) => (
      <div key={`${lock.leaseNamespace}/${lock.leaseName}`} className={cssNames(styles.notice, styles.lock)}>
        <Icon small material="lock" />
        <span data-testid="change-preview-lock">{describeLock(lock)}. Proceed anyway?</span>
      </div>
    ))}
    {prepared.locksUnknown !== undefined && (
      <div className={cssNames(styles.notice, styles.lock)} data-testid="change-preview-locks-unknown">
        <Icon small material="lock" />
        <span>Freelens could not check for locks: {prepared.locksUnknown}. Proceed anyway?</span>
      </div>
    )}
    {prepared.conflict && (
      <div className={cssNames(styles.notice, styles.conflict)} data-testid="change-preview-conflict">
        <Icon small material="sync_problem" />
        <span>
          {prepared.request.target.kind} {prepared.request.target.name} changed since it was seen
          {prepared.conflict.seenResourceVersion && prepared.conflict.currentResourceVersion
            ? ` (version ${prepared.conflict.seenResourceVersion} → ${prepared.conflict.currentResourceVersion})`
            : ""}
          . The change below is on top of what is there now.
        </span>
      </div>
    )}
    {prepared.conflict?.changedSinceSeen && (
      <details>
        <summary>What changed in the meantime</summary>
        <DiffView diff={prepared.conflict.changedSinceSeen} />
      </details>
    )}
    <div className={cssNames(styles.notice, styles[prepared.dryRun.result])} data-testid="change-preview-dry-run">
      <Icon small material={dryRunIcon[prepared.dryRun.result]} />
      <span>{describeDryRun(prepared.dryRun)}</span>
    </div>
    {prepared.diff && (
      <details open={prepared.diff.split("\n").length <= 40}>
        <summary>What changes</summary>
        <DiffView diff={prepared.diff} testId="change-preview-diff" />
      </details>
    )}
  </div>
);
