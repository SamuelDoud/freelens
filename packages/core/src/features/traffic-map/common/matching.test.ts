/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { compareRanks, matchKey, missHttpMatch, pathMatches, rankOf, splitPathQuery } from "./matching";

const request = (path: string, extra: { method?: string; headers?: Record<string, string> } = {}) => {
  const { path: bare, query } = splitPathQuery(path);

  return {
    path: bare,
    query,
    method: extra.method ?? "GET",
    headers: new Map(Object.entries(extra.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value])),
  };
};

describe("HTTPRoute matches", () => {
  // The PathPrefix example of the specification.
  it("matches a path prefix element by element, ignoring a trailing slash", () => {
    expect(pathMatches("PathPrefix", "/abc", "/abc")).toBe(true);
    expect(pathMatches("PathPrefix", "/abc", "/abc/")).toBe(true);
    expect(pathMatches("PathPrefix", "/abc", "/abc/def")).toBe(true);
    expect(pathMatches("PathPrefix", "/abc", "/abcd")).toBe(false);
    expect(pathMatches("PathPrefix", "/abc/", "/abc")).toBe(true);
    expect(pathMatches("PathPrefix", "/", "/anything")).toBe(true);
  });

  it("matches an exact path and a whole regular expression", () => {
    expect(pathMatches("Exact", "/login", "/login")).toBe(true);
    expect(pathMatches("Exact", "/login", "/login/")).toBe(false);
    expect(pathMatches("RegularExpression", "/v[0-9]+/.*", "/v2/items")).toBe(true);
    expect(pathMatches("RegularExpression", "/v[0-9]+", "/v2/items")).toBe(false);
    expect(pathMatches("RegularExpression", "([", "/x")).toBe(false);
  });

  // The example of HTTPRouteRule.matches: the matches of a rule are ORed, their conditions ANDed.
  it("needs every condition of a match: path /foo with version v2, or path /v2/foo", () => {
    const matches = [
      { path: { value: "/foo" }, headers: [{ name: "version", value: "v2" }] },
      { path: { value: "/v2/foo" } },
    ];
    const matching = (req: ReturnType<typeof request>) =>
      matches.some((match) => missHttpMatch(match, req) === undefined);

    expect(matching(request("/foo", { headers: { Version: "v2" } }))).toBe(true);
    expect(matching(request("/foo"))).toBe(false);
    expect(matching(request("/v2/foo"))).toBe(true);
    expect(missHttpMatch(matches[0], request("/foo", { headers: { version: "v1" } }))).toBe(
      'the header version is "v1", not "v2"',
    );
  });

  it("compares methods, header names in any case, header values and query parameters exactly", () => {
    const match = {
      path: { type: "PathPrefix", value: "/api" },
      method: "POST",
      headers: [{ name: "X-Env", value: "canary" }],
      queryParams: [{ name: "debug", value: "1" }],
    };

    expect(
      missHttpMatch(match, request("/api/items?debug=1", { method: "POST", headers: { "x-env": "canary" } })),
    ).toBeUndefined();
    expect(missHttpMatch(match, request("/api/items?debug=1", { headers: { "x-env": "canary" } }))).toBe(
      "the method is GET, not POST",
    );
    expect(missHttpMatch(match, request("/api/items", { method: "POST", headers: { "x-env": "canary" } }))).toBe(
      "the query parameter debug is missing",
    );
  });

  it("only considers the first of several header matches of the same name", () => {
    const match = {
      headers: [
        { name: "x", value: "1" },
        { name: "X", value: "2" },
      ],
    };

    expect(missHttpMatch(match, request("/", { headers: { x: "1" } }))).toBeUndefined();
  });

  it("orders matches: exact path, longer prefix, method, more headers, more query parameters", () => {
    const sorted = [
      { path: { value: "/" } },
      { path: { value: "/api" }, queryParams: [{ name: "a", value: "1" }] },
      { path: { value: "/api" }, headers: [{ name: "h", value: "1" }] },
      { path: { value: "/api" }, method: "GET" },
      { path: { value: "/api/v1" } },
      { path: { type: "Exact", value: "/api" } },
    ]
      .map((match, index) => ({ index, rank: rankOf(match) }))
      .sort((left, right) => compareRanks(left.rank, right.rank))
      .map(({ index }) => index);

    expect(sorted).toEqual([5, 4, 3, 2, 1, 0]);
  });

  it("gives matches that select the same requests the same key", () => {
    expect(matchKey("HTTPRoute", { path: { value: "/api/" } })).toBe(
      matchKey("HTTPRoute", { path: { type: "PathPrefix", value: "/api" } }),
    );
    expect(matchKey("HTTPRoute", undefined)).toBe(matchKey("HTTPRoute", { path: { value: "/" } }));
    expect(matchKey("HTTPRoute", { path: { value: "/api" }, method: "GET" })).not.toBe(
      matchKey("HTTPRoute", { path: { value: "/api" } }),
    );
  });
});
