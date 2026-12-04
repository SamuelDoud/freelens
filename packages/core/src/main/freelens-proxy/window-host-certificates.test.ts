/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { X509Certificate } from "node:crypto";
import { generate } from "selfsigned";
import { describe, expect, it, vi } from "vitest";
import freelensProxyCertificateInjectable from "../../common/certificate/freelens-proxy-certificate.injectable";
import { testCertificate, testWindowHostCertificates } from "../../test-utils/test-certificate";
import { getDiForUnitTesting } from "../getDiForUnitTesting";
import windowHostCertificatesInjectable, {
  createWindowHostCertificates,
  maxWindowHosts,
} from "./window-host-certificates.injectable";

vi.mock("selfsigned", () => ({
  generate: vi.fn(async (attributes: { value: string }[]) => ({
    cert: testWindowHostCertificates[attributes[0].value],
  })),
}));

describe("window-host-certificates", () => {
  it("signs a certificate that names the host alone, with the key the proxy has", async () => {
    const di = getDiForUnitTesting();

    di.override(freelensProxyCertificateInjectable, () => ({ get: () => testCertificate, set: () => {} }));

    const certificates = di.inject(windowHostCertificatesInjectable);

    await certificates.secureContextFor("some-cluster-id.renderer.freelens.app");

    expect(generate).toHaveBeenCalledWith(
      [{ name: "commonName", value: "some-cluster-id.renderer.freelens.app" }],
      expect.objectContaining({
        keyType: "ec",
        keyPair: expect.objectContaining({ privateKey: testCertificate.private }),
        ca: { key: testCertificate.private, cert: testCertificate.cert },
        extensions: [
          { name: "subjectAltName", altNames: [{ type: 2, value: "some-cluster-id.renderer.freelens.app" }] },
        ],
      }),
    );
    expect(
      certificates.isIssued(
        new X509Certificate(testWindowHostCertificates["some-cluster-id.renderer.freelens.app"]).raw,
      ),
    ).toBe(true);
  });
});

describe("createWindowHostCertificates", () => {
  const raw = new X509Certificate(testCertificate.cert).raw;

  it("makes a certificate for the window's host and for each cluster frame's host, once each", async () => {
    const issue = vi.fn(async () => testCertificate.cert);
    const certificates = createWindowHostCertificates(testCertificate, issue, vi.fn());

    await certificates.secureContextFor("renderer.freelens.app");
    await certificates.secureContextFor("some-cluster-id.renderer.freelens.app");
    await certificates.secureContextFor("Some-Cluster-Id.renderer.freelens.app");

    expect(issue.mock.calls).toEqual([["renderer.freelens.app"], ["some-cluster-id.renderer.freelens.app"]]);
    expect(certificates.isIssued(raw)).toBe(true);
  });

  it.each(["localhost", "127.0.0.1", "example.com", "a.b.renderer.freelens.app", "renderer.freelens.app.example.com"])(
    "leaves %s to the shared certificate",
    (host) => {
      const issue = vi.fn(async () => testCertificate.cert);
      const certificates = createWindowHostCertificates(testCertificate, issue, vi.fn());

      expect(certificates.secureContextFor(host)).toBeUndefined();
      expect(issue).not.toHaveBeenCalled();
    },
  );

  it("knows only the certificates it made", () => {
    const certificates = createWindowHostCertificates(testCertificate, async () => testCertificate.cert, vi.fn());

    expect(certificates.isIssued(raw)).toBe(false);
  });

  it("keeps a bounded number of hosts, and leaves the hosts past them to the shared certificate", async () => {
    const issue = vi.fn(async () => testCertificate.cert);
    const certificates = createWindowHostCertificates(testCertificate, issue, vi.fn());

    for (let index = 0; index < maxWindowHosts; index += 1) {
      await certificates.secureContextFor(`cluster-${index}.renderer.freelens.app`);
    }

    expect(certificates.secureContextFor("one-more.renderer.freelens.app")).toBeUndefined();
    expect(certificates.secureContextFor("cluster-0.renderer.freelens.app")).toBeDefined();
    expect(issue).toHaveBeenCalledTimes(maxWindowHosts);
  });

  it("serves the shared certificate when one cannot be made, and tries again on the next connection", async () => {
    const issue = vi.fn().mockRejectedValueOnce(new Error("some-error")).mockResolvedValue(testCertificate.cert);
    const onError = vi.fn();
    const certificates = createWindowHostCertificates(testCertificate, issue, onError);

    expect(await certificates.secureContextFor("some-cluster-id.renderer.freelens.app")).toBeDefined();
    expect(onError).toHaveBeenCalledWith("some-cluster-id.renderer.freelens.app", expect.any(Error));
    expect(certificates.isIssued(raw)).toBe(false);

    await certificates.secureContextFor("some-cluster-id.renderer.freelens.app");

    expect(issue).toHaveBeenCalledTimes(2);
    expect(certificates.isIssued(raw)).toBe(true);
  });
});
