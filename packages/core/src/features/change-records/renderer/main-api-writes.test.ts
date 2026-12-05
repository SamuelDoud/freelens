/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it, vi } from "vitest";
import { changeOfMainWrite } from "./main-api-writes";

import type { KubeApiResource } from "../../../common/rbac";

const known: KubeApiResource[] = [{ kind: "Secret", group: "", version: "v1", apiName: "secrets", namespaced: true }];

const apply = (manifest: string) =>
  changeOfMainWrite({ method: "post", path: "/stack", data: manifest, send: vi.fn() } as never, known);

describe("changeOfMainWrite", () => {
  it("gives an applied object its path", () => {
    const change = apply("apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: a\n");

    expect(change?.request.objectPath).toBe("/api/v1/namespaces/a/secrets/s");
  });

  it("gives no path to an object whose name would collapse into the collection", () => {
    expect(apply("apiVersion: v1\nkind: Secret\nmetadata:\n  name: ..\n  namespace: a\n")?.request.objectPath).toBe(
      undefined,
    );
    expect(apply("apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n  namespace: ..\n")?.request.objectPath).toBe(
      undefined,
    );
  });
});
