/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { describeChildProcessGone, isExpectedExit } from "./describe-child-process-gone";

describe("describeChildProcessGone", () => {
  it("names the process, the reason and the exit code", () => {
    expect(describeChildProcessGone({ type: "Tab", reason: "oom", exitCode: -536870904 })).toBe(
      "Electron Tab process is gone: reason=oom exitCode=-536870904",
    );
    expect(describeChildProcessGone({ type: "Utility", reason: "crashed", exitCode: 1, name: "network" })).toContain(
      '"network"',
    );
  });

  it("treats a clean exit as expected", () => {
    expect(isExpectedExit({ type: "Utility", reason: "clean-exit", exitCode: 0 })).toBe(true);
    expect(isExpectedExit({ type: "GPU", reason: "killed", exitCode: 9 })).toBe(false);
  });
});
