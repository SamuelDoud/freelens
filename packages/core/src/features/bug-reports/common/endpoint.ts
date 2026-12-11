/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The receiver's address: the build's, or one given for testing. Reports go over HTTPS only; plain
 * HTTP is allowed for a receiver on this machine, which only a test sets up.
 */
export const resolveReportsEndpoint = (configured: string, override?: string): string => {
  const value = override?.trim() || configured;
  const url = new URL(value);
  const loopbackForTesting = Boolean(override?.trim()) && loopbackHosts.has(url.hostname);

  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackForTesting)) {
    throw new Error(`Reports are sent over HTTPS only, not to ${url.origin}`);
  }

  return value.replace(/\/+$/, "");
};
