/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { createNamespaceWatchBudget, namespacePollConcurrency } from "./namespace-watch-budget";

describe("createNamespaceWatchBudget", () => {
  it("hands out as many watches as the limit, and one more once one is given back", () => {
    const budget = createNamespaceWatchBudget({ limit: 2 });
    const first = budget.acquire();

    expect(first).toBeDefined();
    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeUndefined();

    first?.();

    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeUndefined();
  });

  it("gives a watch back once however often it is given back", () => {
    const budget = createNamespaceWatchBudget({ limit: 2 });
    const first = budget.acquire();

    budget.acquire();
    first?.();
    first?.();

    expect(budget.acquire()).toBeDefined();
    expect(budget.acquire()).toBeUndefined();
  });

  it("says when the watches run out, once until some are free again", () => {
    const onExhausted = vi.fn();
    const budget = createNamespaceWatchBudget({ limit: 1, onExhausted });
    const only = budget.acquire();

    budget.acquire();
    budget.acquire();

    expect(onExhausted).toHaveBeenCalledTimes(1);
    expect(onExhausted).toHaveBeenCalledWith(1);

    only?.();
    budget.acquire();
    budget.acquire();

    expect(onExhausted).toHaveBeenCalledTimes(2);
  });

  it("lists each namespace without a watch less often when there are many, to keep the rate of lists bounded", () => {
    const budget = createNamespaceWatchBudget({ pollIntervalMs: 30_000, pollsPerSecond: 10 });
    const polled = Array.from({ length: 300 }, () => budget.addPolled(false));

    expect(budget.pollIntervalMs(false)).toBe(30_000);

    const more = Array.from({ length: 700 }, () => budget.addPolled(false));

    expect(budget.pollIntervalMs(false)).toBe(100_000);
    expect(budget.polledCount(false)).toBe(1000);

    for (const stop of [...more, ...more]) stop();

    expect(budget.pollIntervalMs(false)).toBe(30_000);
    expect(polled).toHaveLength(300);
  });

  it("paces the lists for the screen apart from those of the background", () => {
    const budget = createNamespaceWatchBudget({ pollIntervalMs: 30_000, pollsPerSecond: 10 });

    Array.from({ length: 2000 }, () => budget.addPolled(true));
    Array.from({ length: 10 }, () => budget.addPolled(false));

    expect(budget.pollIntervalMs(true)).toBe(200_000);
    expect(budget.pollIntervalMs(false)).toBe(30_000);
    expect(budget.polledCount(true)).toBe(2000);
  });

  it("runs a few lists of namespaces without a watch at a time", async () => {
    const budget = createNamespaceWatchBudget();
    let inFlight = 0;
    let mostInFlight = 0;
    const list = async () => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;

      return "some-items";
    };

    const results = await Promise.all(Array.from({ length: 20 }, () => budget.poll(list)));

    expect(results).toEqual(Array(20).fill("some-items"));
    expect(mostInFlight).toBe(namespacePollConcurrency);
  });
});
