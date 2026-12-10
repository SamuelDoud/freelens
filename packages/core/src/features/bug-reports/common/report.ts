/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The version of the report's shape, which the receiver checks. */
export const reportSchema = 1;

/** What a report may hold; the receiver enforces the same limits (reports-server/internal/report). */
export const reportLimits = {
  descriptionBytes: 8 * 1024,
  emailLength: 254,
  logLines: 200,
  logLineBytes: 500,
  recentErrors: 5,
  recentErrorBytes: 8 * 1024,
  bodyBytes: 192 * 1024,
} as const;

/** Which process went: the window's page, a cluster's view, the GPU process, or the whole app. */
export type CrashProcess = "window" | "cluster-frame" | "gpu" | "app";

export type CrashStatus = "new" | "offered" | "sent" | "dismissed";

/** What is kept on this machine about a crash. Nothing of it leaves unless the user sends it. */
export interface CrashSummary {
  readonly id: string;
  readonly process: CrashProcess;
  readonly reason: string;
  readonly exitCode: number | null;
  /** When it happened, ISO 8601 */
  readonly at: string;
  readonly uptimeSeconds?: number;
  /** How many times it happened within the fold window */
  readonly count: number;
  /** For an app crash: whether Electron wrote a crash dump, which tells a crash from a kill */
  readonly native?: boolean;
  /** For an app crash: the last lines its log had, read at the next start */
  readonly log?: readonly string[];
  /** For a cluster frame: whose frame, for its own log file */
  readonly clusterId?: string;
  readonly status: CrashStatus;
}

/** What the user chose in the composer. */
export interface ComposeOptions {
  readonly description: string;
  readonly email: string;
  readonly crashId?: string;
  readonly includeLogs: boolean;
  readonly includeCrash: boolean;
  readonly hideIdentifiers: boolean;
}

export interface RedactionCounts {
  readonly secrets: number;
  readonly identifiers: number;
  readonly truncatedLines: number;
}

/** A report ready to send: `text` is the request body, exactly. */
export interface ComposedReport {
  readonly id: string;
  readonly text: string;
  readonly bytes: number;
  readonly counts: RedactionCounts;
  readonly endpoint: string;
}

export type SendResult =
  | { readonly ok: true; readonly reference: string }
  | { readonly ok: false; readonly error: string; readonly retryAfterSeconds?: number };

/** A crash for the composer and the offer: what the user is told about it. */
export interface CrashOffer {
  readonly id: string;
  readonly title: string;
}

const reasonText: Record<string, string> = {
  oom: "out of memory",
  crashed: "crashed",
  "abnormal-exit": "exited abnormally",
  "launch-failed": "could not start",
  "integrity-failure": "failed an integrity check",
  unknown: "stopped",
};

const processText: Record<CrashProcess, string> = {
  window: "The Freelens window",
  "cluster-frame": "A cluster view",
  gpu: "The GPU process",
  app: "Freelens",
};

/** How a crash is named to the user: "A cluster view stopped", "The Freelens window ran out of memory". */
export const describeCrash = ({
  process,
  reason,
  count,
  native,
}: Pick<CrashSummary, "process" | "reason" | "count" | "native">) => {
  const what =
    process === "app"
      ? native
        ? "Freelens crashed last time"
        : "Freelens quit unexpectedly last time"
      : `${processText[process]} ${reason === "oom" ? "ran out of memory" : (reasonText[reason] ?? reason)}`;

  return count > 1 ? `${what} (${count} times)` : what;
};
