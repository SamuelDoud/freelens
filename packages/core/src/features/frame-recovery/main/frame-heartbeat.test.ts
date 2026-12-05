/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { FrameHeartbeat, heartbeatIntervalMs, unresponsiveAfterMs } from "./frame-heartbeat";

const setup = () => {
  let clock = 1_000_000;
  const frames = new Map([["a", { frameId: 4, processId: 6 }]]);
  let visible = true;
  const dependencies = {
    getFrames: () => frames.entries(),
    ping: vi.fn(),
    isWindowVisible: () => visible,
    now: () => clock,
    warn: vi.fn(),
    unresponsive: vi.fn(),
    responsive: vi.fn(),
  };
  const heartbeat = new FrameHeartbeat(dependencies);

  return {
    heartbeat,
    dependencies,
    frames,
    setVisible: (value: boolean) => (visible = value),
    advance: (ms: number) => (clock += ms),
    /** Ticks every interval until `ms` have passed */
    run: (ms: number) => {
      for (let waited = 0; waited < ms; waited += heartbeatIntervalMs) {
        clock += heartbeatIntervalMs;
        heartbeat.tick();
      }
    },
  };
};

describe("FrameHeartbeat", () => {
  it("pings on every tick, with a number that goes up", () => {
    const { heartbeat, dependencies } = setup();

    heartbeat.tick();
    heartbeat.tick();

    expect(dependencies.ping.mock.calls).toEqual([[1], [2]]);
  });

  it("flags a frame at 30 s of silence, not at 25 s", () => {
    const { heartbeat, dependencies, run } = setup();

    heartbeat.onPong("a");
    run(unresponsiveAfterMs - heartbeatIntervalMs);
    expect(dependencies.unresponsive).not.toHaveBeenCalled();

    run(heartbeatIntervalMs);
    expect(dependencies.unresponsive).toHaveBeenCalledTimes(1);
    expect(dependencies.unresponsive.mock.calls[0][0]).toBe("a");

    run(60_000);
    expect(dependencies.unresponsive).toHaveBeenCalledTimes(1);
  });

  it("warns once at 10 s", () => {
    const { heartbeat, dependencies, run } = setup();

    heartbeat.onPong("a");
    run(25_000);

    expect(dependencies.warn).toHaveBeenCalledTimes(1);
  });

  it("ignores a frame that never answered", () => {
    const { dependencies, run } = setup();

    run(120_000);

    expect(dependencies.warn).not.toHaveBeenCalled();
    expect(dependencies.unresponsive).not.toHaveBeenCalled();
  });

  it("starts the count again after a tick that came late, as after a sleep", () => {
    const { heartbeat, dependencies, run, advance } = setup();

    heartbeat.onPong("a");
    run(15_000);
    advance(8 * 60 * 60 * 1000);
    heartbeat.tick();
    run(15_000);

    expect(dependencies.unresponsive).not.toHaveBeenCalled();
  });

  it("starts the count again when asked, for the machine waking up", () => {
    const { heartbeat, dependencies, run } = setup();

    heartbeat.onPong("a");
    run(25_000);
    heartbeat.restartCounts();
    run(25_000);

    expect(dependencies.unresponsive).not.toHaveBeenCalled();
  });

  it("clears the flag with a pong", () => {
    const { heartbeat, dependencies, run } = setup();

    heartbeat.onPong("a");
    run(unresponsiveAfterMs);
    heartbeat.onPong("a");

    expect(dependencies.responsive).toHaveBeenCalledExactlyOnceWith("a");

    run(25_000);
    expect(dependencies.unresponsive).toHaveBeenCalledTimes(1);
  });

  it("does not judge while the window is not shown", () => {
    const { heartbeat, dependencies, run, setVisible } = setup();

    heartbeat.onPong("a");
    setVisible(false);
    run(120_000);

    expect(dependencies.unresponsive).not.toHaveBeenCalled();
  });

  it("forgets a frame that was replaced, and clears what was said of it", () => {
    const { heartbeat, dependencies, frames, run } = setup();

    heartbeat.onPong("a");
    run(unresponsiveAfterMs);
    frames.set("a", { frameId: 9, processId: 8 });
    run(heartbeatIntervalMs);

    expect(dependencies.responsive).toHaveBeenCalledExactlyOnceWith("a");

    run(120_000);
    expect(dependencies.unresponsive).toHaveBeenCalledTimes(1);
  });
});
