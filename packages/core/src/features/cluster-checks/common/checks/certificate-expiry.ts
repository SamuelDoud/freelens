/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/**
 * When the first certificate of a PEM text expires, read from its DER without a library: the
 * checks run in the renderer, synchronously, where Node's X509Certificate is not available.
 * Undefined when the text holds no certificate it can read.
 */
export const certificateNotAfter = (pem: string): Date | undefined => {
  const match = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);

  if (!match) {
    return undefined;
  }

  try {
    const binary = globalThis.atob(match[1].replace(/\s+/g, ""));
    const der = Uint8Array.from(binary, (char) => char.charCodeAt(0));

    return readNotAfter(der);
  } catch {
    return undefined;
  }
};

interface Element {
  readonly tag: number;
  readonly start: number;
  readonly end: number;
}

const readElement = (der: Uint8Array, offset: number): Element => {
  const tag = der[offset];
  let length = der[offset + 1];
  let start = offset + 2;

  if (length & 0x80) {
    const bytes = length & 0x7f;

    length = 0;
    for (let index = 0; index < bytes; index++) {
      length = length * 256 + der[start + index];
    }
    start += bytes;
  }

  if (tag === undefined || start + length > der.length) {
    throw new Error("Truncated DER");
  }

  return { tag, start, end: start + length };
};

const children = (der: Uint8Array, parent: Element): Element[] => {
  const result: Element[] = [];

  for (let offset = parent.start; offset < parent.end; ) {
    const element = readElement(der, offset);

    result.push(element);
    offset = element.end;
  }

  return result;
};

const readTime = (der: Uint8Array, element: Element): Date => {
  const text = String.fromCharCode(...der.subarray(element.start, element.end));
  // UTCTime (0x17) has a two-digit year: 50 to 99 are 19xx, as RFC 5280 says.
  const full =
    element.tag === 0x17 ? `${Number(text.slice(0, 2)) >= 50 ? "19" : "20"}${text}` : element.tag === 0x18 ? text : "";
  const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(full);

  if (!parts) {
    throw new Error("Unknown time format");
  }

  const [, year, month, day, hour, minute, second] = parts.map(Number);

  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
};

// Certificate ::= SEQUENCE { tbsCertificate, ... }; TBSCertificate ::= SEQUENCE { [0] version
// OPTIONAL, serialNumber, signature, issuer, validity SEQUENCE { notBefore, notAfter }, ... }
const readNotAfter = (der: Uint8Array): Date => {
  const certificate = readElement(der, 0);
  const tbs = children(der, certificate)[0];
  const fields = children(der, tbs);
  const validity = fields[fields[0].tag === 0xa0 ? 4 : 3];

  return readTime(der, children(der, validity)[1]);
};
