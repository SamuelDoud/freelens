/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { ReportRedactor } from "./redact-report";
import { reportLimits, reportSchema } from "./report";

import type { ReportIdentifiers } from "./redact-report";
import type { ComposeOptions, CrashSummary, RedactionCounts } from "./report";

export interface ReportApp {
  readonly version: string;
  readonly electron: string;
  readonly chrome: string;
  readonly node: string;
  readonly os: string;
  readonly osRelease: string;
  readonly arch: string;
}

/** What the app gathered for a report, before the user's choices and redaction. */
export interface ReportInputs {
  readonly app: ReportApp;
  readonly features: Readonly<Record<string, unknown>>;
  readonly crash?: CrashSummary;
  readonly recentErrors: readonly string[];
  /** The last lines of the main process's log */
  readonly mainLog: readonly string[];
  /** The last lines of the crashed cluster frame's own log */
  readonly frameLog: readonly string[];
  readonly identifiers: ReportIdentifiers;
}

const encoder = new TextEncoder();

export const byteLength = (text: string) => encoder.encode(text).length;

const utf8Bytes = (codePoint: number) => (codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4);

/** Cuts text to at most `max` bytes of UTF-8, marking the cut with "…" (3 bytes). */
export const capBytes = (text: string, max: number): string => {
  if (text.length * 3 <= max || byteLength(text) <= max) {
    return text;
  }

  let bytes = 0;
  let end = 0;

  for (const character of text) {
    const size = utf8Bytes(character.codePointAt(0) ?? 0);

    if (bytes + size > max - 3) {
      break;
    }
    bytes += size;
    end += character.length;
  }

  return `${text.slice(0, end)}…`;
};

/** The bytes a line takes in the pretty-printed JSON, near enough to decide how many to drop. */
const jsonLineBytes = (line: string) => byteLength(JSON.stringify(line)) + 8;

/**
 * Builds the body of a report: the JSON that is previewed and sent, byte for byte. Each log line is
 * redacted, cut to its limit, and the oldest lines go first when the body would be too large.
 */
export const buildReport = (
  inputs: ReportInputs,
  options: ComposeOptions,
): { text: string; counts: RedactionCounts } => {
  const redactor = new ReportRedactor(inputs.identifiers, options.hideIdentifiers);
  const crash = options.includeCrash ? inputs.crash : undefined;
  const collectLines = (lines: readonly string[]) =>
    lines.slice(-reportLimits.logLines).map((line) => capBytes(redactor.collected(line), reportLimits.logLineBytes));

  let mainLog = options.includeLogs ? collectLines(crash?.log ?? inputs.mainLog) : [];
  let frameLog = options.includeLogs && crash?.process === "cluster-frame" ? collectLines(inputs.frameLog) : [];
  const recentErrors = options.includeLogs
    ? inputs.recentErrors
        .slice(-reportLimits.recentErrors)
        .map((error) => capBytes(redactor.collected(error), reportLimits.recentErrorBytes))
    : [];
  const description = capBytes(redactor.typed(options.description.trim()), reportLimits.descriptionBytes);
  const email = options.email.trim().slice(0, reportLimits.emailLength);
  let truncatedLines = 0;

  const render = () => {
    const logs =
      mainLog.length || frameLog.length
        ? { ...(mainLog.length ? { main: mainLog } : {}), ...(frameLog.length ? { frame: frameLog } : {}) }
        : undefined;
    const body = {
      schema: reportSchema,
      kind: crash ? "crash" : "bug",
      source: "app",
      description,
      ...(email ? { email } : {}),
      app: inputs.app,
      features: inputs.features,
      ...(crash
        ? {
            crash: {
              process: crash.process,
              reason: crash.reason,
              exitCode: crash.exitCode,
              at: crash.at,
              ...(crash.uptimeSeconds === undefined ? {} : { uptimeSeconds: crash.uptimeSeconds }),
              count: crash.count,
              ...(crash.native === undefined ? {} : { native: crash.native }),
            },
          }
        : {}),
      ...(recentErrors.length ? { recentErrors } : {}),
      ...(logs ? { logs } : {}),
      redaction: { secrets: redactor.secrets, identifiers: redactor.identifiers, truncatedLines },
    };

    return JSON.stringify(body, null, 2);
  };

  let text = render();

  for (let attempt = 0; attempt < 5 && byteLength(text) > reportLimits.bodyBytes; attempt++) {
    let excess = byteLength(text) - reportLimits.bodyBytes;
    const drop = (lines: string[]) => {
      let count = 0;

      while (excess > 0 && count < lines.length) {
        excess -= jsonLineBytes(lines[count]);
        count++;
      }
      truncatedLines += count;

      return lines.slice(count);
    };

    mainLog = drop(mainLog);
    frameLog = drop(frameLog);
    text = render();
  }

  return {
    text,
    counts: { secrets: redactor.secrets, identifiers: redactor.identifiers, truncatedLines },
  };
};
