/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { redactSecrets, trimStderr } from "./redact";

describe("what a failing credential command printed", () => {
  it("loses anything shaped like a key or a token", () => {
    const text = [
      "using AKIAIOSFODNN7EXAMPLE and ASIAY34FZKBOKMUTVV7A",
      "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      '{"SessionToken": "IQoJb3JpZ2luX2VjEJr//////////wEaCXVzLXdlc3QtMiJHMEUCIQ"}',
      "Authorization: Bearer ya29.a0AfH6SMBx-very-secret",
      "id token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    ].join("\n");
    const redacted = redactSecrets(text);

    expect(redacted).not.toMatch(/AKIA|ASIA|wJalr|IQoJ|ya29|eyJ/);
    expect(redacted).toContain("aws_secret_access_key = [redacted]");
  });

  it("keeps prose that merely names a secret", () => {
    const text = "There was a problem refreshing your current auth tokens: Reauthentication failed.";

    expect(redactSecrets(text)).toBe(text);
  });

  it("keeps what says why it failed: paths, profile names, messages", () => {
    const text = "Error: profile work-sso: open /home/me/.aws/sso/cache/token.json: no such file or directory";

    expect(redactSecrets(text)).toBe(text);
  });

  it("keeps the last lines, cut short", () => {
    const stderr = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");

    expect(trimStderr(stderr)).toBe(["line 14", "line 15", "line 16", "line 17", "line 18", "line 19"].join("\n"));
    expect(trimStderr("x".repeat(2000), { maxChars: 10 })).toBe(`…${"x".repeat(10)}`);
  });
});
