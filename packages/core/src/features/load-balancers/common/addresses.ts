/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** An address as a number, with its family: enough to count the addresses of a pool and test membership. */
interface Address {
  readonly family: 4 | 6;
  readonly value: bigint;
}

const parseIpv4 = (text: string): bigint | undefined => {
  const parts = text.split(".");

  if (parts.length !== 4) return undefined;

  let value = 0n;

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
    value = value * 256n + BigInt(part);
  }

  return value;
};

const parseIpv6 = (text: string): bigint | undefined => {
  if (!/^[0-9a-fA-F:.]+$/.test(text) || text.split("::").length > 2) return undefined;

  const [head, tail] = text.includes("::") ? text.split("::") : [text, undefined];
  const groups = (part: string | undefined) => (part ? part.split(":") : []);
  const left = groups(head);
  const right = groups(tail);
  const missing = 8 - left.length - right.length;

  if ((tail === undefined && missing !== 0) || missing < 0) return undefined;

  const all = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right];
  let value = 0n;

  for (const group of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return undefined;
    value = (value << 16n) + BigInt(Number.parseInt(group, 16));
  }

  return value;
};

export const parseAddress = (text: string): Address | undefined => {
  const trimmed = text.trim();
  const v4 = parseIpv4(trimmed);

  if (v4 !== undefined) return { family: 4, value: v4 };

  const v6 = parseIpv6(trimmed);

  return v6 === undefined ? undefined : { family: 6, value: v6 };
};

/** A block of a pool: a CIDR or a range "first-last", inclusive. */
export interface AddressBlock {
  readonly family: 4 | 6;
  readonly first: bigint;
  readonly last: bigint;
}

/** A pool's entry ("192.168.10.0/24", "192.168.10.240-192.168.10.250", "fc00::/120"); undefined when unreadable. */
export const parseBlock = (text: string): AddressBlock | undefined => {
  const entry = text.trim();
  const slash = entry.indexOf("/");

  if (slash >= 0) {
    const base = parseAddress(entry.slice(0, slash));
    const bits = Number(entry.slice(slash + 1));
    const width = base?.family === 4 ? 32 : 128;

    if (!base || !Number.isInteger(bits) || bits < 0 || bits > width) return undefined;

    const size = 1n << BigInt(width - bits);
    const first = (base.value / size) * size;

    return { family: base.family, first, last: first + size - 1n };
  }

  const dash = entry.indexOf("-");

  if (dash >= 0) {
    const first = parseAddress(entry.slice(0, dash));
    const last = parseAddress(entry.slice(dash + 1));

    if (!first || !last || first.family !== last.family || last.value < first.value) return undefined;

    return { family: first.family, first: first.value, last: last.value };
  }

  const single = parseAddress(entry);

  return single && { family: single.family, first: single.value, last: single.value };
};

export const blockSize = (block: AddressBlock) => block.last - block.first + 1n;

export const blockContains = (block: AddressBlock, address: string) => {
  const parsed = parseAddress(address);

  return Boolean(parsed && parsed.family === block.family && parsed.value >= block.first && parsed.value <= block.last);
};
