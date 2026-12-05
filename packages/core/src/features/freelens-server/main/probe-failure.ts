/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** The TLS errors that say the server's certificate does not chain to the CA the client trusts. */
const certificateErrorCodes = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_UNTRUSTED",
  "CERT_SIGNATURE_FAILURE",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** A probe that failed because the server's certificate is not trusted: the marker's CA may have changed. */
export class FreelensServerCertificateError extends Error {}

const causeOf = (error: unknown) => (error instanceof Error && error.cause instanceof Error ? error.cause : undefined);

/** Why a probe failed, in a sentence, with the cause that undici hides in `error.cause`. */
export const describeProbeFailure = (error: unknown): Error => {
  const cause = causeOf(error);
  const code = (cause as { code?: string } | undefined)?.code;

  if (code && certificateErrorCodes.has(code)) {
    return new FreelensServerCertificateError(
      `its certificate is not trusted by the CA in the marker (${cause?.message ?? code})`,
    );
  }

  const message = error instanceof Error ? error.message : String(error);

  return new Error(cause ? `${message} (${cause.message})` : message);
};
