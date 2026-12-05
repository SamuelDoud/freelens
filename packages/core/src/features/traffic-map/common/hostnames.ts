/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

// Hostnames as the Gateway API compares them. A hostname that starts with "*." is a suffix match
// of one label or more: "*.example.com" matches "a.example.com" and "a.b.example.com", never
// "example.com". An empty or missing hostname matches every host.

const normalize = (hostname: string | undefined) => (hostname ?? "").trim().toLowerCase().replace(/\.$/, "");

const isWildcard = (hostname: string) => hostname.startsWith("*.");

/** Whether a listener's or a route's hostname takes requests for a host. */
export const hostnameMatches = (pattern: string | undefined, host: string): boolean => {
  const wanted = normalize(pattern);
  const actual = normalize(host);

  if (!wanted) return true;

  if (isWildcard(wanted)) {
    const suffix = wanted.slice(1);

    return actual.endsWith(suffix) && actual.length > suffix.length;
  }

  return wanted === actual;
};

/**
 * The hostname a route serves on a listener: the more specific of the two when one covers the
 * other, "" when neither restricts it, and undefined when they share no host at all.
 */
export const intersectHostnames = (listener: string | undefined, route: string | undefined): string | undefined => {
  const left = normalize(listener);
  const right = normalize(route);

  if (!left) return right;
  if (!right) return left;

  if (!isWildcard(right)) return hostnameMatches(left, right) ? right : undefined;
  if (!isWildcard(left)) return hostnameMatches(right, left) ? left : undefined;

  // Both wildcards: the longer suffix is inside the shorter one, or they are apart.
  if (left.endsWith(right.slice(1))) return left;
  if (right.endsWith(left.slice(1))) return right;

  return undefined;
};

/**
 * The hostnames a route serves on a listener: the listener's own when the route names none, else
 * those of the route's that the listener's hostname takes; empty when none of them does.
 */
export const routeHostnamesOn = (
  listenerHostname: string | undefined,
  routeHostnames: readonly string[] | undefined,
) => {
  if (!routeHostnames?.length) {
    return [normalize(listenerHostname)];
  }

  return [
    ...new Set(
      routeHostnames
        .map((hostname) => intersectHostnames(listenerHostname, hostname))
        .filter((hostname): hostname is string => hostname !== undefined),
    ),
  ];
};

/**
 * How specific a hostname that matches a host is, as the specification orders them: first the
 * characters of a hostname without a wildcard, then the characters of any hostname. Larger wins.
 */
export const hostnameSpecificity = (hostname: string | undefined): readonly [number, number] => {
  const value = normalize(hostname);

  return [isWildcard(value) ? 0 : value.length, value.length];
};

export const compareSpecificity = (left: readonly [number, number], right: readonly [number, number]) =>
  right[0] - left[0] || right[1] - left[1];

const schemePorts: Record<string, number> = { http: 80, https: 443 };

/** The host of a "host:port" (or "[v6]:port"), and the port: the one given, or the one of a scheme given. */
export const splitHostPort = (value: string): { host: string; port?: number } => {
  const scheme = /^([a-z]+):\/\//i.exec(value.trim())?.[1]?.toLowerCase();
  const trimmed = value
    .trim()
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/\/.*$/, "");
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(trimmed);
  const port = match?.[2] ? Number(match[2]) : scheme ? schemePorts[scheme] : undefined;
  const host = normalize(match ? match[1] : trimmed);

  return port !== undefined ? { host, port } : { host };
};

export const displayHostname = (hostname: string | undefined) => normalize(hostname) || "any host";
