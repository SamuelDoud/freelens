/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { computed, observable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollWhileActive } from "./poll-while-active";

describe("pollWhileActive", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls while active, pauses while not, and catches up when active again", () => {
    const active = observable.box(true);
    const poll = vi.fn();
    const stop = pollWhileActive(
      computed(() => active.get()),
      10,
      poll,
    );

    expect(poll).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(poll).toHaveBeenCalledTimes(3);

    runInAction(() => active.set(false));
    vi.advanceTimersByTime(60_000);
    expect(poll).toHaveBeenCalledTimes(3);

    runInAction(() => active.set(true));
    expect(poll).toHaveBeenCalledTimes(4);

    stop();
    vi.advanceTimersByTime(60_000);
    expect(poll).toHaveBeenCalledTimes(4);
  });

  it("waits the interval it is given at each poll, counted from the end of a poll that returns a promise", async () => {
    let seconds = 10;
    let finish = () => {};
    const poll = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const stop = pollWhileActive(
      computed(() => true),
      () => seconds,
      poll,
    );

    expect(poll).toHaveBeenCalledTimes(1);

    // Still running: nothing more however long it takes.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(1);

    seconds = 25;
    finish();
    await vi.advanceTimersByTimeAsync(24_000);
    expect(poll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(poll).toHaveBeenCalledTimes(2);

    // Stopped while a poll runs: its end schedules nothing.
    stop();
    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
  });
});
