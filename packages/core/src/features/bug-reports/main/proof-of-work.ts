/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createHash } from "node:crypto";

const maxAttempts = 2 ** 28;

const leadingZeroBits = (digest: Buffer) => {
  let bits = 0;

  for (const byte of digest) {
    if (byte !== 0) {
      return bits + Math.clz32(byte) - 24;
    }
    bits += 8;
  }

  return bits;
};

/** The hash the receiver judges a solution by (reports-server/internal/pow). */
export const powDigest = (challenge: string, nonce: string, body: string) => {
  const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");

  return createHash("sha256").update(`${challenge}:${nonce}:${bodyHash}`).digest();
};

/**
 * Finds a nonce that makes the hash of the challenge, the nonce and the body start with
 * `difficulty` zero bits. Yields to the event loop as it goes, so the main process keeps serving.
 */
export const solveProofOfWork = async (challenge: string, difficulty: number, body: string): Promise<string> => {
  const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");

  for (let nonce = 0; nonce < maxAttempts; nonce++) {
    const digest = createHash("sha256").update(`${challenge}:${nonce}:${bodyHash}`).digest();

    if (leadingZeroBits(digest) >= difficulty) {
      return String(nonce);
    }
    if (nonce % 5000 === 4999) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  throw new Error("No proof of work found");
};
