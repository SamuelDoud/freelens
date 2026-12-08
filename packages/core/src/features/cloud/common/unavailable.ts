/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * Why a cloud call was not made or gave nothing. The same reasons, by the same names, as the
 * `Unavailable` of the control-plane providers, so that a cloud source passes one on unchanged.
 */
export type CloudUnavailableReason =
  | "no-credentials"
  | "credentials-expired"
  | "cloud-denied"
  | "identity-mismatch"
  | "switched-off"
  | "unreachable"
  | "not-enabled";

export interface CloudUnavailable {
  readonly reason: CloudUnavailableReason;
  /** The specifics, in a sentence or two, for the user. */
  readonly message: string;
  /** What fixes it, to copy. */
  readonly fix?: { readonly kind: "command"; readonly text: string; readonly cost?: string };
  /** When Freelens tries again on its own, in epoch milliseconds; undefined when it waits for the user. */
  readonly retryAt?: number;
  /** What the failing command wrote to stderr: trimmed, with anything shaped like a secret removed. */
  readonly stderr?: string;
}

export const isCloudUnavailable = (value: unknown): value is CloudUnavailable =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as CloudUnavailable).reason === "string" &&
  typeof (value as CloudUnavailable).message === "string";

/** A cloud call that was refused or failed, carrying why, for code that throws rather than returns. */
export class CloudUnavailableError extends Error {
  constructor(readonly unavailable: CloudUnavailable) {
    super(unavailable.message);
    this.name = "CloudUnavailableError";
  }
}
