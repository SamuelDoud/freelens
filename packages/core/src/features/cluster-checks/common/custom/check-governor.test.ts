/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { CheckGovernor, customChecksBudgetMs } from "./check-governor";

import type { CheckDefinition } from "../finding";
import type { CustomCheckSpec } from "./custom-check";

const custom = (id: string, text = "problem: a") =>
  ({
    id,
    source: { type: "local", file: "f.yaml" },
    spec: { name: id, text } as unknown as CustomCheckSpec,
  }) as CheckDefinition;
const builtin = (id: string) => ({ id }) as CheckDefinition;
const minute = 60_000;

const setup = () => {
  let clock = 0;

  return { governor: new CheckGovernor(() => clock), advance: (ms: number) => (clock += ms) };
};

describe("CheckGovernor", () => {
  it("lets a check that is stopped once run again, and pauses it after the second run in a row", () => {
    const { governor } = setup();
    const check = custom("a");

    governor.settle(check, { ms: 500, stopped: "stopped: x" });
    expect(governor.hold(check)).toBeUndefined();

    governor.settle(check, { ms: 500, stopped: "stopped: x" });
    expect(governor.hold(check)).toBe("paused: stopped 2 runs in a row");
  });

  it("pauses for a minute, then two, then four, up to half an hour", () => {
    const { governor, advance } = setup();
    const check = custom("a");
    const pauses: number[] = [];

    for (let run = 0; run < 8; run++) {
      governor.settle(check, { ms: 1, stopped: "stopped" });

      let waited = 0;

      while (governor.hold(check)) {
        advance(minute / 2);
        waited += minute / 2;
      }

      pauses.push(waited / minute);
    }

    expect(pauses).toEqual([0, 1, 2, 4, 8, 16, 30, 30]);
  });

  it("runs the check again once it fits, and forgets the stops", () => {
    const { governor, advance } = setup();
    const check = custom("a");

    governor.settle(check, { ms: 1, stopped: "stopped" });
    governor.settle(check, { ms: 1, stopped: "stopped" });
    advance(minute);
    expect(governor.hold(check)).toBeUndefined();

    governor.settle(check, { ms: 1 });
    governor.settle(check, { ms: 1, stopped: "stopped" });

    expect(governor.hold(check)).toBeUndefined();
  });

  it("ends the pause when the text of the check changes", () => {
    const { governor } = setup();

    governor.settle(custom("a"), { ms: 1, stopped: "stopped" });
    governor.settle(custom("a"), { ms: 1, stopped: "stopped" });

    expect(governor.hold(custom("a"))).toBeDefined();
    expect(governor.hold(custom("a", "problem: b"))).toBeUndefined();
  });

  it("never holds a built-in check", () => {
    const { governor } = setup();

    governor.settle(builtin("pod"), { ms: 10_000, stopped: "stopped" });
    governor.settle(builtin("pod"), { ms: 10_000, stopped: "stopped" });

    expect(governor.hold(builtin("pod"))).toBeUndefined();
  });

  it("defers the checks of the user once they have used the time of a run, and runs them first next time", () => {
    const { governor } = setup();
    const checks = [custom("a"), custom("b"), custom("c")];

    governor.beginRun();
    governor.settle(checks[0], { ms: customChecksBudgetMs + 1 });

    expect(governor.hold(checks[1])).toMatch(/waits for the next run/);
    expect(governor.hold(checks[2])).toMatch(/waits for the next run/);

    governor.beginRun();

    expect(governor.order(checks).map((check) => check.id)).toEqual(["b", "c", "a"]);
    expect(governor.hold(checks[1])).toBeUndefined();
  });
});
