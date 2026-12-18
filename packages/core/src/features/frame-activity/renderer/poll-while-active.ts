/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { reaction } from "mobx";

import type { FrameActivity } from "./frame-activity.injectable";

/**
 * Runs `poll` every `seconds` while the frame is active, and at once when it
 * becomes active again, so that what it shows is current when it is seen.
 * Returns the function that stops it.
 *
 * `seconds` may be a function, read again for each wait, for a poll whose
 * cost changes. A poll that returns a promise is run again only that long
 * after the promise settles, so that a slow poll never overlaps the next.
 */
export function pollWhileActive(
  activity: FrameActivity,
  seconds: number | (() => number),
  poll: () => void | Promise<void>,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Changed whenever the polling stops, so that a poll ending later schedules nothing.
  let run = 0;

  const stopTimer = () => {
    clearTimeout(timer);
    timer = undefined;
    run++;
  };

  const scheduleNext = (current: number) => {
    if (current === run) {
      const wait = typeof seconds === "function" ? seconds() : seconds;

      timer = setTimeout(() => tick(current), wait * 1000);
    }
  };

  const tick = (current: number) => {
    let result: void | Promise<void>;

    try {
      result = poll();
    } catch (error) {
      scheduleNext(current);
      throw error;
    }

    if (result instanceof Promise) {
      // The poll reports its own failure; a rejection must not stop the polling.
      result.catch(() => {}).finally(() => scheduleNext(current));
    } else {
      scheduleNext(current);
    }
  };

  const stopReaction = reaction(
    () => activity.get(),
    (active) => {
      stopTimer();

      if (active) {
        tick(run);
      }
    },
    { fireImmediately: true },
  );

  return () => {
    stopReaction();
    stopTimer();
  };
}
