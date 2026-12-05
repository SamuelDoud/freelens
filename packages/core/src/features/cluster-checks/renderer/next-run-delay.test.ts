/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { nextRunDelay } from "./findings.injectable";

describe("nextRunDelay", () => {
  it("waits for the interval after the last run when the run was quick", () => {
    expect(nextRunDelay({ interval: 1000, lastRun: 10_000, lastDuration: 50, now: 10_300 })).toBe(700);
  });

  it("waits three times what a slow run took, so that checks do not keep the window busy", () => {
    expect(nextRunDelay({ interval: 1000, lastRun: 10_000, lastDuration: 900, now: 10_900 })).toBe(1800);
  });

  it("does not wait when the time is already over", () => {
    expect(nextRunDelay({ interval: 1000, lastRun: 0, lastDuration: 10, now: 20_000 })).toBe(0);
  });
});
