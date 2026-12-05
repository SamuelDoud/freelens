/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { logUncaughtExceptions } from "./log-uncaught-exceptions";

describe("logUncaughtExceptions", () => {
  it("logs the stack of an uncaught exception instead of leaving it to the error box", () => {
    const target = new EventEmitter();
    const logError = vi.fn();

    logUncaughtExceptions(target, logError);
    target.emit("uncaughtException", new Error("Render frame was disposed"));

    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][0]).toContain("Render frame was disposed");
  });
});
