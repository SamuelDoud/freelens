/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { cleanChatTitle, newChatTitle, titleFromMessage } from "./chat-title";

describe("newChatTitle", () => {
  it("is AI chat when the name is free, then numbers from 2", () => {
    expect(newChatTitle([])).toBe("AI chat");
    expect(newChatTitle(["AI chat"])).toBe("AI chat 2");
    expect(newChatTitle(["AI chat", "AI chat 2"])).toBe("AI chat 3");
  });

  it("reuses the lowest free name", () => {
    expect(newChatTitle(["AI chat 2"])).toBe("AI chat");
    expect(newChatTitle(["AI chat", "AI chat 3"])).toBe("AI chat 2");
  });
});

describe("titleFromMessage", () => {
  it("keeps a short message as it is, on one line", () => {
    expect(titleFromMessage("  why is\n  web failing? ")).toBe("why is web failing?");
  });

  it("cuts a long message at a word boundary within about 30 characters", () => {
    const title = titleFromMessage("Which pods in the payments namespace are restarting and why does it happen?");

    expect(title).toBe("Which pods in the payments…");
    expect(title.length).toBeLessThanOrEqual(31);
  });

  it("cuts a message of one long word hard", () => {
    expect(titleFromMessage("x".repeat(80))).toBe(`${"x".repeat(30)}…`);
  });
});

describe("cleanChatTitle", () => {
  it("trims, collapses whitespace and limits the length", () => {
    expect(cleanChatTitle("  my \t chat ")).toBe("my chat");
    expect(cleanChatTitle("y".repeat(100))).toHaveLength(60);
    expect(cleanChatTitle("   ")).toBe("");
  });
});
