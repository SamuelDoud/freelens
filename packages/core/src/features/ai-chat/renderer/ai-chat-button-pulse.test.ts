/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(join(import.meta.dirname, "ai-chat-button.module.scss"), "utf8");
const pulse = /\.pulsing::after\s*\{\s*animation:\s*([^;]+);/.exec(stylesheet)?.[1];

describe("the pulse of the AI chat button", () => {
  it("plays a few times, then stops", () => {
    expect(pulse).toMatch(/\s\d+$/);
  });

  it("moves in steps, so that the window does not draw a frame at the display's rate while it plays", () => {
    expect(pulse).toMatch(/steps\(\d+\)/);
  });
});
