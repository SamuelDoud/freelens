/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { defaultAiCheckModelPreferences, readAiCheckModelPreferences, suggestCheapModel } from "./preferences";

describe("the check model's settings", () => {
  it("is off for every cluster by default, and keeps its caps within bounds", () => {
    expect(readAiCheckModelPreferences(undefined)).toEqual(defaultAiCheckModelPreferences);
    expect(
      readAiCheckModelPreferences({
        provider: "codex",
        model: " gpt-6-luna ",
        clusters: { a: true, b: false, c: "yes" },
        intervalMinutes: 1,
        themesPerRun: 500,
        toolCallsPerRun: -3,
      }),
    ).toMatchObject({
      provider: "codex",
      model: "gpt-6-luna",
      clusters: { a: true },
      intervalMinutes: 10,
      themesPerRun: 50,
      toolCallsPerRun: 0,
    });
  });

  it("suggests a small model among those a source reports", () => {
    expect(
      suggestCheapModel([
        { id: "opus", name: "Opus" },
        { id: "haiku", name: "Haiku" },
      ]),
    ).toEqual({ id: "haiku", name: "Haiku" });
    expect(suggestCheapModel([{ id: "gpt-6-luna", name: "GPT-6 Luna" }])?.id).toBe("gpt-6-luna");
    expect(suggestCheapModel([{ id: "big", name: "Big" }])).toBeUndefined();
  });
});
