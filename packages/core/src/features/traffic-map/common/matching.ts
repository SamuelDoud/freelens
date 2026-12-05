/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { GrpcRouteMatch, HttpRouteMatch, RouteKind, RouteRule, StringMatch } from "./gateway-api";

// The matches of HTTPRoute rules, as the Gateway API specification defines them: a request has to
// meet every condition of one match of a rule, and a rule without matches takes every request.

export interface HttpRequestParts {
  readonly path: string;
  readonly method?: string;
  /** Header names in lower case. */
  readonly headers: ReadonlyMap<string, string>;
  readonly query: ReadonlyMap<string, string>;
}

/** How a match ranks against the others that also match a request, per the precedence rules. */
export interface MatchRank {
  /** 2 for an Exact path, 1 for a PathPrefix, 0 for a regular expression, whose precedence is up to the implementation. */
  readonly pathKind: number;
  readonly pathLength: number;
  readonly method: boolean;
  readonly headers: number;
  readonly query: number;
}

const pathTypeRank: Record<string, number> = { Exact: 2, PathPrefix: 1, RegularExpression: 0 };

export const pathOf = (match: HttpRouteMatch | undefined) => ({
  type: match?.path?.type ?? "PathPrefix",
  value: match?.path?.value ?? "/",
});

const fullMatch = (pattern: string, value: string) => {
  try {
    return new RegExp(`^(?:${pattern})$`).test(value);
  } catch {
    return false;
  }
};

/** Whether a path matches; a PathPrefix compares whole path elements, so "/abc" takes "/abc/def" but not "/abcd". */
export const pathMatches = (type: string, value: string, path: string) => {
  switch (type) {
    case "Exact":
      return path === value;
    case "RegularExpression":
      return fullMatch(value, path);
    default: {
      const prefix = value.replace(/\/+$/, "");

      return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
    }
  }
};

const firstOfEachName = (matches: readonly StringMatch[] | undefined, caseInsensitive: boolean) => {
  const seen = new Set<string>();

  return (matches ?? []).filter((match) => {
    const name = caseInsensitive ? match.name.toLowerCase() : match.name;

    if (seen.has(name)) return false;
    seen.add(name);

    return true;
  });
};

const valueMatches = (match: StringMatch, actual: string | undefined) =>
  actual !== undefined &&
  (match.type === "RegularExpression" ? fullMatch(match.value, actual) : actual === match.value);

/** Why a request misses a match, or undefined when it meets every condition of it. */
export const missHttpMatch = (match: HttpRouteMatch | undefined, request: HttpRequestParts): string | undefined => {
  const path = pathOf(match);

  if (!pathMatches(path.type, path.value, request.path)) {
    return path.type === "Exact"
      ? `the path is not exactly ${path.value}`
      : path.type === "RegularExpression"
        ? `the path does not match the expression ${path.value}`
        : `the path is not under ${path.value}`;
  }

  if (match?.method && match.method !== (request.method ?? "GET")) {
    return `the method is ${request.method ?? "GET"}, not ${match.method}`;
  }

  for (const header of firstOfEachName(match?.headers, true)) {
    const actual = request.headers.get(header.name.toLowerCase());

    if (!valueMatches(header, actual)) {
      return actual === undefined
        ? `the header ${header.name} is missing`
        : `the header ${header.name} is "${actual}", not ${header.type === "RegularExpression" ? `matching ${header.value}` : `"${header.value}"`}`;
    }
  }

  for (const param of firstOfEachName(match?.queryParams, false)) {
    const actual = request.query.get(param.name);

    if (!valueMatches(param, actual)) {
      return actual === undefined
        ? `the query parameter ${param.name} is missing`
        : `the query parameter ${param.name} differs`;
    }
  }

  return undefined;
};

export const rankOf = (match: HttpRouteMatch | undefined): MatchRank => {
  const path = pathOf(match);

  return {
    pathKind: pathTypeRank[path.type] ?? 0,
    pathLength: path.value.length,
    method: Boolean(match?.method),
    headers: firstOfEachName(match?.headers, true).length,
    query: firstOfEachName(match?.queryParams, false).length,
  };
};

/** Negative when the left match takes precedence. */
export const compareRanks = (left: MatchRank, right: MatchRank) =>
  right.pathKind - left.pathKind ||
  (left.pathKind === 1 ? right.pathLength - left.pathLength : 0) ||
  Number(right.method) - Number(left.method) ||
  right.headers - left.headers ||
  right.query - left.query;

/** In words, why the left match ranks below the right one; undefined when they rank the same. */
export const whyRanksBelow = (left: MatchRank, right: MatchRank, leftPath: string, rightPath: string) => {
  if (left.pathKind !== right.pathKind) {
    const names = ["a regular expression", "a path prefix", "an exact path"];

    return `${names[right.pathKind]} (${rightPath}) takes precedence over ${names[left.pathKind]} (${leftPath})`;
  }

  if (left.pathKind === 1 && left.pathLength !== right.pathLength) {
    return `the longer prefix ${rightPath} takes precedence over ${leftPath}`;
  }

  if (left.method !== right.method) return "the other match also names the method";
  if (left.headers !== right.headers) return `the other match names more headers (${right.headers} to ${left.headers})`;
  if (left.query !== right.query)
    return `the other match names more query parameters (${right.query} to ${left.query})`;

  return undefined;
};

/** The matches of a rule, the implicit one that takes every request when it names none. */
export const matchesOf = (rule: RouteRule): readonly (HttpRouteMatch | undefined)[] =>
  rule.matches?.length ? rule.matches : [undefined];

const sortedPairs = (matches: readonly StringMatch[] | undefined, caseInsensitive: boolean) =>
  firstOfEachName(matches, caseInsensitive)
    .map(
      (match) =>
        `${caseInsensitive ? match.name.toLowerCase() : match.name}${match.type === "RegularExpression" ? "~" : "="}${match.value}`,
    )
    .sort()
    .join("&");

/** What a match selects, so that two matches that select the same requests have the same key. */
export const matchKey = (kind: RouteKind, match: (HttpRouteMatch & GrpcRouteMatch) | undefined) => {
  if (kind === "GRPCRoute") {
    const method = match?.method;

    return `${method?.type ?? "Exact"}:${method?.service ?? "*"}/${method?.method ?? "*"}|${sortedPairs(match?.headers, true)}`;
  }

  const path = pathOf(match);
  const value = path.type === "PathPrefix" ? path.value.replace(/\/+$/, "") || "/" : path.value;

  return `${path.type}:${value}|${match?.method ?? ""}|${sortedPairs(match?.headers, true)}|${sortedPairs(match?.queryParams, false)}`;
};

/** A short text of a match, such as "GET /api (prefix) x-env=canary". */
export const describeMatch = (kind: RouteKind, match: (HttpRouteMatch & GrpcRouteMatch) | undefined) => {
  if (kind === "GRPCRoute") {
    const method = match?.method;
    const headers = (match?.headers ?? []).map((header) => `${header.name}=${header.value}`);

    return [method ? `${method.service ?? "*"}/${method.method ?? "*"}` : "any method", ...headers].join(" ");
  }

  if (kind !== "HTTPRoute") return "all traffic";

  const path = pathOf(match);
  const pathText =
    path.type === "Exact" ? `= ${path.value}` : path.type === "RegularExpression" ? `~ ${path.value}` : path.value;
  const headers = (match?.headers ?? []).map(
    (header) => `${header.name}${header.type === "RegularExpression" ? "~" : "="}${header.value}`,
  );
  const query = (match?.queryParams ?? []).map((param) => `?${param.name}=${param.value}`);

  return [match?.method, pathText, ...headers, ...query].filter(Boolean).join(" ");
};

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** The path and query of a request path such as "/api/items?page=2". */
export const splitPathQuery = (value: string | undefined) => {
  const raw = value?.trim() || "/";
  const [path, query = ""] = raw.split("?", 2);
  const params = new Map<string, string>();

  for (const part of query.split("&").filter(Boolean)) {
    const [name, paramValue = ""] = part.split("=", 2);

    if (!params.has(decode(name))) params.set(decode(name), decode(paramValue));
  }

  return { path: path.startsWith("/") ? path : `/${path}`, query: params };
};
