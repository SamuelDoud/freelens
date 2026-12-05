/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { hostnameMatches, hostnameSpecificity, intersectHostnames, routeHostnamesOn, splitHostPort } from "./hostnames";

describe("Gateway API hostnames", () => {
  it("matches a wildcard as a suffix of one label or more, never the bare domain", () => {
    expect(hostnameMatches("*.example.com", "test.example.com")).toBe(true);
    expect(hostnameMatches("*.example.com", "foo.test.example.com")).toBe(true);
    expect(hostnameMatches("*.example.com", "example.com")).toBe(false);
    expect(hostnameMatches("*.example.com", "test.example.net")).toBe(false);
    expect(hostnameMatches(undefined, "anything.example")).toBe(true);
    expect(hostnameMatches("Shop.Example.com", "shop.example.com")).toBe(true);
  });

  // The examples of HTTPRouteSpec.hostnames in the specification.
  it("takes the routes a listener with an exact hostname takes", () => {
    expect(intersectHostnames("test.example.com", undefined)).toBe("test.example.com");
    expect(intersectHostnames("test.example.com", "test.example.com")).toBe("test.example.com");
    expect(intersectHostnames("test.example.com", "*.example.com")).toBe("test.example.com");
    expect(intersectHostnames("test.example.com", "other.example.com")).toBeUndefined();
  });

  it("takes the routes a listener with a wildcard hostname takes", () => {
    expect(intersectHostnames("*.example.com", "*.example.com")).toBe("*.example.com");
    expect(intersectHostnames("*.example.com", "test.example.com")).toBe("test.example.com");
    expect(intersectHostnames("*.example.com", "foo.test.example.com")).toBe("foo.test.example.com");
    expect(intersectHostnames("*.example.com", "example.com")).toBeUndefined();
    expect(intersectHostnames("*.example.com", "test.example.net")).toBeUndefined();
    expect(intersectHostnames("*.example.com", "*.foo.example.com")).toBe("*.foo.example.com");
  });

  it("gives a route without hostnames the listener's, and drops the route's hostnames the listener does not take", () => {
    expect(routeHostnamesOn("*.example.com", undefined)).toEqual(["*.example.com"]);
    expect(routeHostnamesOn(undefined, undefined)).toEqual([""]);
    expect(routeHostnamesOn("*.example.com", ["a.example.com", "b.example.net"])).toEqual(["a.example.com"]);
    expect(routeHostnamesOn("a.example.com", ["b.example.com"])).toEqual([]);
  });

  it("ranks an exact hostname over a wildcard, and a longer one over a shorter", () => {
    expect(hostnameSpecificity("foo.example.com")).toEqual([15, 15]);
    expect(hostnameSpecificity("*.example.com")).toEqual([0, 13]);
    expect(hostnameSpecificity(undefined)).toEqual([0, 0]);
  });

  it("splits a host from its port and scheme", () => {
    expect(splitHostPort("shop.example.com:8443")).toEqual({ host: "shop.example.com", port: 8443 });
    expect(splitHostPort("https://shop.example.com/cart")).toEqual({ host: "shop.example.com", port: 443 });
    expect(splitHostPort("http://shop.example.com:8080")).toEqual({ host: "shop.example.com", port: 8080 });
    expect(splitHostPort("SHOP.example.com.")).toEqual({ host: "shop.example.com" });
  });
});
