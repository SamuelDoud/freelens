/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeTarget } from "./change-record";
import { holderIdentityOf } from "./locks";

import type { ChangeDryRun } from "./change-record";
import type { Lock } from "./locks";

const time = (milliseconds: number) =>
  Number.isFinite(milliseconds)
    ? new Date(milliseconds).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })
    : "?";

/** What a lock covers: "namespace changes-demo", "Deployment changes-demo/web and what it owns". */
export const describeLockScope = (lock: Pick<Lock, "scope" | "target">) =>
  lock.scope === "namespace" && lock.target.kind === "Namespace"
    ? `namespace ${lock.target.name}`
    : `${describeTarget(lock.target)}${lock.scope === "subtree" ? " and what it owns" : ""}`;

/** "sam on laptop locked namespace a (Upgrading the database) since 10:02, until 10:17". */
export const describeLock = (lock: Lock) =>
  `${holderIdentityOf(lock.holder) || lock.holderIdentity} locked ${describeLockScope(lock)}${
    lock.reason ? ` (${lock.reason})` : ""
  } since ${time(lock.acquiredAt)}, until ${time(lock.expiresAt)}`;

export const describeDryRun = (dryRun: ChangeDryRun) => {
  switch (dryRun.result) {
    case "allowed":
      return "Allowed by admission in a dry run";
    case "denied":
      return `Denied in a dry run: ${dryRun.message ?? "no reason given"}`;
    case "unavailable":
      return `Dry run unavailable: ${dryRun.message ?? "no reason given"}`;
    default:
      return "No dry run for this change";
  }
};
