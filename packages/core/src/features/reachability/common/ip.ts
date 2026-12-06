/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

/** An address range: an IPv4 or IPv6 network as a number and a prefix length. */
export interface Cidr {
  readonly family: 4 | 6;
  readonly network: bigint;
  readonly prefix: number;
}

const parseIpv4 = (text: string): bigint | undefined => {
  const parts = text.split(".");

  if (parts.length !== 4) return undefined;

  let value = 0n;

  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
    value = (value << 8n) | BigInt(Number(part));
  }

  return value;
};

const parseIpv6 = (text: string): bigint | undefined => {
  let address = text;
  const lastColon = address.lastIndexOf(":");

  // An IPv4 address in the last 32 bits, as in ::ffff:10.0.0.1, written as two groups.
  if (address.includes(".", lastColon)) {
    const v4 = parseIpv4(address.slice(lastColon + 1));

    if (v4 === undefined) return undefined;
    address = `${address.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }

  const halves = address.split("::");

  if (halves.length > 2) return undefined;

  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groupsOf(halves[0]);
  const rest = halves.length === 2 ? groupsOf(halves[1]) : [];
  const given = head.length + rest.length;

  if (halves.length === 1 ? given !== 8 : given > 7) return undefined;

  const groups = [...head, ...Array.from({ length: halves.length === 2 ? 8 - given : 0 }, () => "0"), ...rest];
  let value = 0n;

  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return undefined;
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }

  return value;
};

const bitsOf = (family: 4 | 6) => (family === 4 ? 32 : 128);

const maskOf = (family: 4 | 6, prefix: number) => {
  const bits = bitsOf(family);

  return prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix);
};

/** An address or a range in CIDR notation, or undefined when it is neither. */
export const parseCidr = (text: string): Cidr | undefined => {
  const [address, prefixText, ...extra] = text.trim().split("/");

  if (extra.length || !address) return undefined;

  const v4 = parseIpv4(address);
  const family = v4 !== undefined ? 4 : 6;
  const value = v4 ?? parseIpv6(address);

  if (value === undefined) return undefined;

  const bits = bitsOf(family);
  const prefix = prefixText === undefined ? bits : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : Number.NaN;

  if (!(prefix >= 0 && prefix <= bits)) return undefined;

  return { family, network: value & maskOf(family, prefix), prefix };
};

/** Whether the range `inner` lies wholly inside `outer`. */
export const cidrContains = (outer: Cidr, inner: Cidr) =>
  outer.family === inner.family &&
  outer.prefix <= inner.prefix &&
  (inner.network & maskOf(outer.family, outer.prefix)) === outer.network;

/** Whether two ranges share an address. */
export const cidrOverlaps = (left: Cidr, right: Cidr) => cidrContains(left, right) || cidrContains(right, left);
