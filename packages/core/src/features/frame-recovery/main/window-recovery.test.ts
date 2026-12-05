/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crashWindowMs, unresponsiveAfterMs, WindowRecovery } from "./window-recovery";

const setup = () => {
  let clock = 0;
  const dependencies = {
    reload: vi.fn(),
    quit: vi.fn(),
    now: () => clock,
    describeContext: () => "/cluster/abc",
    logError: vi.fn(),
    logWarn: vi.fn(),
    askAfterRepeatedCrash: vi.fn(async () => "quit" as "reload" | "quit"),
    askWhileUnresponsive: vi.fn(async () => "wait" as "wait" | "reload"),
  };

  return { dependencies, recovery: new WindowRecovery(dependencies), advance: (ms: number) => (clock += ms) };
};

describe("WindowRecovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads after a crash and logs the reason, the exit code and the place", () => {
    const { recovery, dependencies } = setup();

    recovery.onRenderProcessGone({ reason: "oom", exitCode: 9 });

    expect(dependencies.reload).toHaveBeenCalledTimes(1);
    expect(dependencies.logError.mock.calls[0][0]).toMatch(/reason=oom.*exitCode=9.*\/cluster\/abc/);
  });

  it("does not reload after a clean exit, nor when the window is closing", () => {
    const { recovery, dependencies } = setup();

    recovery.onRenderProcessGone({ reason: "clean-exit", exitCode: 0 });
    recovery.close();
    recovery.onRenderProcessGone({ reason: "crashed", exitCode: 1 });

    expect(dependencies.reload).not.toHaveBeenCalled();
  });

  it("stops reloading after three crashes in five minutes and asks", async () => {
    const { recovery, dependencies, advance } = setup();

    for (let i = 0; i < 4; i++) {
      recovery.onRenderProcessGone({ reason: "crashed", exitCode: 1 });
      advance(1000);
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(dependencies.reload).toHaveBeenCalledTimes(3);
    expect(dependencies.askAfterRepeatedCrash).toHaveBeenCalledTimes(1);
    expect(dependencies.quit).toHaveBeenCalledTimes(1);
  });

  it("forgets crashes older than five minutes", () => {
    const { recovery, dependencies, advance } = setup();

    for (let i = 0; i < 6; i++) {
      recovery.onRenderProcessGone({ reason: "crashed", exitCode: 1 });
      advance(crashWindowMs / 2);
    }

    expect(dependencies.reload).toHaveBeenCalledTimes(6);
    expect(dependencies.askAfterRepeatedCrash).not.toHaveBeenCalled();
  });

  it("asks once the window has been unresponsive for 30 s, and reloads on request", async () => {
    const { recovery, dependencies } = setup();

    dependencies.askWhileUnresponsive.mockResolvedValueOnce("reload");
    recovery.onUnresponsive();

    await vi.advanceTimersByTimeAsync(unresponsiveAfterMs - 1);
    expect(dependencies.askWhileUnresponsive).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(dependencies.askWhileUnresponsive).toHaveBeenCalledTimes(1);
    expect(dependencies.reload).toHaveBeenCalledTimes(1);
  });

  it("a window that answers again cancels the question", async () => {
    const { recovery, dependencies } = setup();

    recovery.onUnresponsive();
    await vi.advanceTimersByTimeAsync(unresponsiveAfterMs / 2);
    recovery.onResponsive();
    await vi.advanceTimersByTimeAsync(unresponsiveAfterMs * 2);

    expect(dependencies.askWhileUnresponsive).not.toHaveBeenCalled();
  });

  it("asks again after another 30 s when the user chose to wait", async () => {
    const { recovery, dependencies } = setup();

    recovery.onUnresponsive();
    await vi.advanceTimersByTimeAsync(unresponsiveAfterMs * 2);

    expect(dependencies.askWhileUnresponsive).toHaveBeenCalledTimes(2);
    expect(dependencies.reload).not.toHaveBeenCalled();
  });
});
