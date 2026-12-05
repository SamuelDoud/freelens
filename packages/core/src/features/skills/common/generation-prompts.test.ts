/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { generatePrompt, generateTooltips } from "./generation-prompts";

describe("generatePrompt", () => {
  it("asks the global skill to survey every connected cluster and keep what they share", () => {
    const prompt = generatePrompt({ kind: "global" });

    expect(prompt).toContain("fleet-conventions");
    expect(prompt).toMatch(/list_clusters/);
    expect(prompt).toMatch(/every cluster connected/);
    expect(prompt).toMatch(/only what holds across them/);
    expect(prompt).toMatch(/If only one cluster is connected, say so/);
  });

  it("keeps the cluster and multiview prompts to their own clusters", () => {
    expect(generatePrompt({ kind: "cluster", id: "c1", name: "alpha" })).toContain('Survey the cluster "alpha"');
    expect(generatePrompt({ kind: "multiview", id: "m1", name: "Prod" })).toContain(
      'each cluster of the multiview "Prod"',
    );
  });

  it("gives each scope its own tooltip", () => {
    expect(new Set(Object.values(generateTooltips)).size).toBe(3);
    expect(generateTooltips.global).toMatch(/connected clusters/);
  });
});
