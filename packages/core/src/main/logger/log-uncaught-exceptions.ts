/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { LogFunction } from "@freelensapp/logger";

export interface ProcessWithErrors {
  on(event: "uncaughtException", listener: (error: Error) => void): unknown;
}

/**
 * Electron answers an uncaught exception in the main process with a modal error box, and where
 * nobody can click it (a headless session) with an abort. Most of what reaches it is a failed
 * send to a window or frame that went away, which the application survives. Logging the stack
 * keeps the diagnosis and leaves the process running.
 */
export function logUncaughtExceptions(target: ProcessWithErrors, logError: LogFunction): void {
  target.on("uncaughtException", (error) => {
    logError(`Uncaught exception in the main process: ${error?.stack ?? error}`);
  });
}
