/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { collectionPath, objectPath, pathSegment } from "./resources";

import type { KubeApiResource } from "../../../common/rbac";

const secrets: KubeApiResource = { kind: "Secret", group: "", version: "v1", apiName: "secrets", namespaced: true };
const nodes: KubeApiResource = { kind: "Node", group: "", version: "v1", apiName: "nodes", namespaced: false };

describe("pathSegment", () => {
  it.each(["", ".", ".."])("refuses %j, which the URL would collapse into the parent path", (value) => {
    expect(() => pathSegment(value)).toThrow(/not a valid name/);
  });

  it("encodes everything else, dots inside a name included", () => {
    expect(pathSegment("a/b c")).toBe("a%2Fb%20c");
    expect(pathSegment("...")).toBe("...");
    expect(pathSegment("my.app")).toBe("my.app");
  });
});

describe("API paths", () => {
  it("build the path of an object and its collection", () => {
    expect(objectPath(secrets, "s", "a")).toBe("/api/v1/namespaces/a/secrets/s");
    expect(collectionPath(secrets)).toBe("/api/v1/secrets");
  });

  it("never address a collection for an object, nor another namespace", () => {
    expect(() => objectPath(secrets, ".", "a")).toThrow();
    expect(() => objectPath(secrets, "..", "a")).toThrow();
    expect(() => objectPath(secrets, "s", "..")).toThrow(/namespace/);
    expect(() => collectionPath(secrets, ".")).toThrow(/namespace/);
  });

  it("ignore the namespace of a cluster-wide kind", () => {
    expect(collectionPath(nodes, "..")).toBe("/api/v1/nodes");
    expect(() => objectPath(nodes, "..")).toThrow();
  });
});
