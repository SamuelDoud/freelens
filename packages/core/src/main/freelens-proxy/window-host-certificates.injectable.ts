/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { createSecureContext } from "node:tls";
import { loggerInjectionToken } from "@freelensapp/logger";
import { getInjectable } from "@ogre-tools/injectable";
import { generate } from "selfsigned";
import freelensProxyCertificateInjectable from "../../common/certificate/freelens-proxy-certificate.injectable";
import type { SecureContext } from "node:tls";

import type { SelfSignedCert } from "../../common/certificate/certificate";

/** The window's own host and the host of each cluster's frame */
const windowHost = /^(?:[a-z0-9-]+\.)?renderer\.freelens\.app$/;

/** The hosts kept at once; a host past them gets the shared certificate, as all did before */
export const maxWindowHosts = 256;

/**
 * Certificates that name one host of the windows each.
 *
 * Chromium carries every request to an origin over one HTTP/2 connection, at most 256 at a time,
 * and queues the rest until one ends. It also reuses that connection for another origin of the
 * same address when the certificate it got covers that origin too, as the shared certificate of
 * `*.renderer.freelens.app` does: every cluster's frame then shares one connection, and a cluster
 * whose watches take all of it leaves the frames of the others waiting. A certificate of a single
 * host is valid for that host alone, so each frame gets a connection of its own.
 */
export interface WindowHostCertificates {
  /** The TLS context of a host of the windows, or undefined for any other host */
  secureContextFor(host: string): Promise<SecureContext> | undefined;
  /** Whether the certificate, in DER, is one of these */
  isIssued(raw: Buffer): boolean;
}

export const createWindowHostCertificates = (
  shared: SelfSignedCert,
  issue: (host: string) => Promise<string>,
  onError: (host: string, error: unknown) => void,
): WindowHostCertificates => {
  const contexts = new Map<string, Promise<SecureContext>>();
  const issued = new Set<string>();

  const create = async (host: string) => {
    try {
      const cert = await issue(host);

      issued.add(new X509Certificate(cert).raw.toString("base64"));

      return createSecureContext({ key: shared.private, cert });
    } catch (error) {
      onError(host, error);
      contexts.delete(host);

      return createSecureContext({ key: shared.private, cert: shared.cert });
    }
  };

  return {
    secureContextFor: (host) => {
      const name = host.toLowerCase();

      if (!windowHost.test(name)) {
        return undefined;
      }

      let context = contexts.get(name);

      if (!context) {
        if (contexts.size >= maxWindowHosts) {
          return undefined;
        }

        context = create(name);
        contexts.set(name, context);
      }

      return context;
    },
    isIssued: (raw) => issued.has(raw.toString("base64")),
  };
};

const windowHostCertificatesInjectable = getInjectable({
  id: "window-host-certificates",
  instantiate: (di): WindowHostCertificates => {
    const logger = di.inject(loggerInjectionToken);
    const shared = di.inject(freelensProxyCertificateInjectable).get();

    return createWindowHostCertificates(
      shared,
      async (host) => {
        const notAfterDate = new Date();

        notAfterDate.setFullYear(notAfterDate.getFullYear() + 1);

        // With the key of the shared certificate, which the proxy holds already: no key is made
        const key = createPrivateKey(shared.private);
        const { cert } = await generate([{ name: "commonName", value: host }], {
          algorithm: "sha256",
          notAfterDate,
          keyType: key.asymmetricKeyType === "ec" ? "ec" : "rsa",
          keyPair: {
            privateKey: shared.private,
            publicKey: createPublicKey(key).export({ type: "spki", format: "pem" }).toString(),
          },
          ca: { key: shared.private, cert: shared.cert },
          extensions: [{ name: "subjectAltName", altNames: [{ type: 2, value: host }] }],
        });

        return cert;
      },
      (host, error) => logger.warn(`[FREELENS-PROXY]: failed to make the certificate of ${host}`, error),
    );
  },
});

export default windowHostCertificatesInjectable;
