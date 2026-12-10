/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { SendResult } from "../common/report";

export interface SendResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export interface SendReportDependencies {
  fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }): Promise<SendResponse>;
  solve(challenge: string, difficulty: number, body: string): Promise<string>;
  readonly userAgent: string;
}

interface Answer {
  readonly id?: unknown;
  readonly error?: unknown;
  readonly code?: unknown;
  readonly challenge?: unknown;
  readonly difficulty?: unknown;
}

const readAnswer = async (response: SendResponse): Promise<Answer> => {
  try {
    const value = await response.json();

    return typeof value === "object" && value !== null ? (value as Answer) : {};
  } catch {
    return {};
  }
};

const failure = (response: SendResponse, answer: Answer): SendResult => {
  const retryAfter = Number(response.headers.get("Retry-After"));

  return {
    ok: false,
    error: typeof answer.error === "string" ? answer.error : `The receiver answered ${response.status}.`,
    ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
  };
};

/**
 * Sends a report: asks the receiver for a challenge, proves the work over the body, and posts the
 * body as it is. A challenge that expired while the work was done is asked for again, once.
 */
export const sendReport = async (
  endpoint: string,
  body: string,
  dependencies: SendReportDependencies,
): Promise<SendResult> => {
  const headers = { "User-Agent": dependencies.userAgent };

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const challengeResponse = await dependencies.fetch(`${endpoint}/api/challenge`, { headers });
      const issued = await readAnswer(challengeResponse);

      if (challengeResponse.status !== 200) {
        return failure(challengeResponse, issued);
      }
      if (typeof issued.challenge !== "string" || typeof issued.difficulty !== "number") {
        return { ok: false, error: "The receiver sent no challenge." };
      }

      const nonce = await dependencies.solve(issued.challenge, issued.difficulty, body);
      const response = await dependencies.fetch(`${endpoint}/api`, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "X-Freelens-Challenge": issued.challenge,
          "X-Freelens-Nonce": nonce,
        },
        body,
      });
      const answer = await readAnswer(response);

      if (response.status === 201 && typeof answer.id === "string") {
        return { ok: true, reference: answer.id };
      }
      if (answer.code !== "challenge-expired") {
        return failure(response, answer);
      }
    }

    return { ok: false, error: "The receiver kept refusing the challenge." };
  } catch (error) {
    const cause = (error as { cause?: { message?: string } })?.cause?.message;

    return {
      ok: false,
      error: `Could not reach the receiver: ${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause})` : ""}`,
    };
  }
};
