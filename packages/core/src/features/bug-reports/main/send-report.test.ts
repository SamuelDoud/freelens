/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { powDigest, solveProofOfWork } from "./proof-of-work";
import { sendReport } from "./send-report";

import type { SendResponse } from "./send-report";

const answer = (status: number, body: unknown, headers: Record<string, string> = {}): SendResponse => ({
  status,
  headers: { get: (name) => headers[name] ?? null },
  json: async () => body,
});

describe("proof of work", () => {
  it("hashes as the receiver does", () => {
    // The vector of reports-server/internal/pow/pow_test.go
    expect(powDigest("abc.def", "42", '{"schema":1}').toString("hex")).toBe(
      "b5220ff2e4c18845f56298f6bb86c291dd75ee4904017421270c3a6080bddee1",
    );
  });

  it("finds a nonce that meets the difficulty", async () => {
    const nonce = await solveProofOfWork("challenge", 12, "body");
    const digest = powDigest("challenge", nonce, "body");

    expect(digest[0]).toBe(0);
    expect(digest[1] & 0xf0).toBe(0);
  });
});

describe("sendReport", () => {
  const solve = async () => "7";

  it("asks for a challenge, then posts the body as it is with the proof", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(200, { challenge: "c.s", difficulty: 18 }))
      .mockResolvedValueOnce(answer(201, { id: "R-7K3QX2" }));

    expect(
      await sendReport("https://r/bug-reports", '{"a":1}', { fetch, solve, userAgent: "Freelens/2.11.0" }),
    ).toEqual({
      ok: true,
      reference: "R-7K3QX2",
    });
    expect(fetch).toHaveBeenNthCalledWith(1, "https://r/bug-reports/api/challenge", {
      headers: { "User-Agent": "Freelens/2.11.0" },
    });
    expect(fetch).toHaveBeenNthCalledWith(2, "https://r/bug-reports/api", {
      method: "POST",
      headers: {
        "User-Agent": "Freelens/2.11.0",
        "Content-Type": "application/json",
        "X-Freelens-Challenge": "c.s",
        "X-Freelens-Nonce": "7",
      },
      body: '{"a":1}',
    });
  });

  it("asks again, once, for a challenge that expired", async () => {
    const expired = answer(400, { code: "challenge-expired", error: "The challenge expired" });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer(200, { challenge: "a", difficulty: 1 }))
      .mockResolvedValueOnce(expired)
      .mockResolvedValueOnce(answer(200, { challenge: "b", difficulty: 1 }))
      .mockResolvedValueOnce(expired);

    expect(await sendReport("https://r", "{}", { fetch, solve, userAgent: "x" })).toEqual({
      ok: false,
      error: "The receiver kept refusing the challenge.",
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("says why it was refused, and how long to wait", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(429, { error: "Too many requests." }, { "Retry-After": "120" }));

    expect(await sendReport("https://r", "{}", { fetch, solve, userAgent: "x" })).toEqual({
      ok: false,
      error: "Too many requests.",
      retryAfterSeconds: 120,
    });
  });

  it("names the cause when the receiver cannot be reached", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") }));
    const result = await sendReport("https://r", "{}", { fetch, solve, userAgent: "x" });

    expect(result).toEqual({ ok: false, error: "Could not reach the receiver: fetch failed (getaddrinfo ENOTFOUND)" });
  });
});
