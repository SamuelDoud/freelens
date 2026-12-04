/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { changeOfApiWrite, parseApiPath } from "./api-writes";

import type { KubeApiResource } from "../../../common/rbac";

const known: KubeApiResource[] = [
  { kind: "Deployment", group: "apps", apiName: "deployments", namespaced: true, version: "v1" },
  { kind: "ConfigMap", group: "", apiName: "configmaps", namespaced: true, version: "v1" },
  { kind: "Namespace", group: "", apiName: "namespaces", namespaced: false, version: "v1" },
];

describe("writes of the frame's API", () => {
  it("parses a path into its parts", () => {
    expect(parseApiPath("/apis/apps/v1/namespaces/a/deployments/web/scale")).toEqual({
      group: "apps",
      version: "v1",
      namespace: "a",
      plural: "deployments",
      name: "web",
      subresource: "scale",
      objectPath: "/apis/apps/v1/namespaces/a/deployments/web",
    });
    expect(parseApiPath("/api/v1/namespaces/a")).toMatchObject({
      plural: "namespaces",
      name: "a",
      namespace: undefined,
    });
    expect(parseApiPath("/api/v1/namespaces/a/configmaps")).toMatchObject({ plural: "configmaps", name: undefined });
    expect(parseApiPath("/version")).toBeUndefined();
  });

  it("makes a create of a POST to a collection", () => {
    expect(
      changeOfApiWrite(
        {
          method: "post",
          path: "/api/v1/namespaces/a/configmaps",
          data: { kind: "ConfigMap", apiVersion: "v1", metadata: { name: "c", namespace: "a" } },
        },
        known,
      ),
    ).toMatchObject({
      action: "create",
      target: { apiVersion: "v1", kind: "ConfigMap", namespace: "a", name: "c" },
      summary: "Create ConfigMap a/c",
      writes: [{ method: "POST", path: "/api/v1/namespaces/a/configmaps" }],
    });
  });

  it("keeps the version a PUT was made from as the one that was seen", () => {
    const change = changeOfApiWrite(
      {
        method: "put",
        path: "/api/v1/namespaces/a/configmaps/c",
        data: { kind: "ConfigMap", metadata: { name: "c", resourceVersion: "7" } },
      },
      known,
    );

    expect(change).toMatchObject({
      action: "edit",
      seenResourceVersion: "7",
      objectPath: "/api/v1/namespaces/a/configmaps/c",
    });
  });

  it("names a scale, and the kind of a patch from the cluster's resources", () => {
    expect(
      changeOfApiWrite(
        {
          method: "patch",
          path: "/apis/apps/v1/namespaces/a/deployments/web/scale",
          data: { spec: { replicas: 3 } },
          contentType: "application/merge-patch+json",
        },
        known,
      ),
    ).toMatchObject({
      action: "scale",
      summary: "Scale Deployment a/web to 3 replicas",
      objectPath: "/apis/apps/v1/namespaces/a/deployments/web",
      writes: [{ method: "PATCH", patchType: "merge" }],
    });
  });

  it("keeps a delete's propagation and grace period", () => {
    expect(
      changeOfApiWrite(
        {
          method: "del",
          path: "/api/v1/namespaces/a",
          query: { propagationPolicy: "Background" },
          data: { gracePeriodSeconds: 0 },
        },
        known,
      )?.writes,
    ).toEqual([
      {
        method: "DELETE",
        path: "/api/v1/namespaces/a",
        options: { propagationPolicy: "Background", gracePeriodSeconds: 0 },
      },
    ]);
  });

  it("leaves out what changes no object: reviews, proxies, tokens", () => {
    expect(
      changeOfApiWrite(
        { method: "post", path: "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", data: {} },
        known,
      ),
    ).toBeUndefined();
    expect(
      changeOfApiWrite({ method: "post", path: "/api/v1/namespaces/a/serviceaccounts/s/token" }, known),
    ).toBeUndefined();
  });
});
