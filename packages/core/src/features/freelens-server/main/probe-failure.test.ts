/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { describeProbeFailure, FreelensServerCertificateError } from "./probe-failure";

const failure = (message: string, causeCode?: string, causeMessage = message) =>
  Object.assign(new TypeError(message), {
    cause: causeCode ? Object.assign(new Error(causeMessage), { code: causeCode }) : undefined,
  });

describe("why the Freelens server does not answer", () => {
  it("says the certificate is not trusted by the CA in the marker", () => {
    const described = describeProbeFailure(
      failure("fetch failed", "SELF_SIGNED_CERT_IN_CHAIN", "self-signed certificate"),
    );

    expect(described).toBeInstanceOf(FreelensServerCertificateError);
    expect(described.message).toContain("not trusted by the CA in the marker");
    expect(described.message).not.toContain("use-system-ca");
  });

  it("keeps the cause of a connection error", () => {
    const described = describeProbeFailure(
      failure("fetch failed", "ECONNREFUSED", "connect ECONNREFUSED 10.0.0.1:443"),
    );

    expect(described).not.toBeInstanceOf(FreelensServerCertificateError);
    expect(described.message).toBe("fetch failed (connect ECONNREFUSED 10.0.0.1:443)");
  });

  it("describes an error without a cause and a thing that is not an error", () => {
    expect(describeProbeFailure(new Error("it answered 503")).message).toBe("it answered 503");
    expect(describeProbeFailure("boom").message).toBe("boom");
  });
});
