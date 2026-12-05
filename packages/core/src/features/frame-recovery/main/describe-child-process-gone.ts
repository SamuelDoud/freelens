/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

export interface ChildProcessGoneDetails {
  type: string;
  reason: string;
  exitCode: number;
  name?: string;
  serviceName?: string;
}

/** Whether the process left on its own accord: those are not crashes worth a line in the log */
export const isExpectedExit = ({ reason }: ChildProcessGoneDetails) => reason === "clean-exit";

export const describeChildProcessGone = ({ type, reason, exitCode, name, serviceName }: ChildProcessGoneDetails) =>
  `Electron ${type} process${name ? ` "${name}"` : ""}${serviceName ? ` (${serviceName})` : ""} is gone: reason=${reason} exitCode=${exitCode}`;
