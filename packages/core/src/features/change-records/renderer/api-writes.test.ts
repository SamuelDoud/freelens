/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { changeOfApiWrite, parseApiPath } from "./api-writes";

import type { KubeApiResource } from "../../../common/rbac";
import type { ApiWrite } from "./api-writes";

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
        query: { propagationPolicy: "Background" },
        options: { propagationPolicy: "Background", gracePeriodSeconds: 0 },
      },
    ]);
  });

  const configMap = "/api/v1/namespaces/a/configmaps/c";

  it.each<[string, ApiWrite]>([
    ["the query of a delete", { method: "del", path: configMap, query: { dryRun: "All" } }],
    ["the query as a list", { method: "del", path: configMap, query: { dryRun: ["All"] } }],
    ["the path of a delete", { method: "del", path: `${configMap}?dryRun=All` }],
    ["the DeleteOptions of a delete", { method: "del", path: configMap, data: { dryRun: ["All"] } }],
    ["the query of a collection delete", { method: "del", path: "/api/v1/namespaces/a/configmaps?dryRun=All" }],
    ["the query of a create", { method: "post", path: "/api/v1/namespaces/a/configmaps", query: { dryRun: "All" } }],
    ["the query of an update", { method: "put", path: configMap, query: { dryRun: "All" } }],
    ["the path of a patch", { method: "patch", path: `${configMap}?fieldManager=x&dryRun=All` }],
    [
      "the DeleteOptions of an eviction",
      { method: "post", path: "/api/v1/namespaces/a/pods/p/eviction", data: { deleteOptions: { dryRun: ["All"] } } },
    ],
    // The API server refuses it: it is not for the pipeline to make it a write.
    ["a value that is not known", { method: "del", path: configMap, query: { dryRun: "true" } }],
  ])("leaves out a dry run: in %s", (_, write) => {
    expect(changeOfApiWrite(write, known)).toBeUndefined();
  });

  it.each<[string, ApiWrite]>([
    ["a query without a value for it", { method: "del", path: configMap, query: { dryRun: undefined } }],
    ["an empty list", { method: "del", path: configMap, data: { dryRun: [] } }],
    // The API server creates and updates these: dryRun is a field of the object there.
    ["a created object", { method: "post", path: "/apis/x.io/v1/namespaces/a/jobs", data: { dryRun: ["All"] } }],
    ["an updated object", { method: "put", path: "/apis/x.io/v1/namespaces/a/jobs/j", data: { dryRun: true } }],
  ])("does not take for a dry run: %s", (_, write) => {
    expect(changeOfApiWrite(write, known)).toBeDefined();
  });

  it("keeps every DeleteOptions field, and the body's over the default in the query", () => {
    const data = {
      kind: "DeleteOptions",
      apiVersion: "v1",
      propagationPolicy: "Orphan",
      preconditions: { uid: "u-1", resourceVersion: "7" },
      ignoreStoreReadErrorWithClusterBreakingPotential: true,
    };
    const change = changeOfApiWrite(
      { method: "del", path: configMap, query: { propagationPolicy: "Background" }, data },
      known,
    );

    expect(change?.writes).toEqual([expect.objectContaining({ options: data })]);
    expect(change?.noPrecondition).toBe(true);
  });

  it("reads the options and preconditions of a delete without a body from its query, as the API server does", () => {
    expect(
      changeOfApiWrite(
        {
          method: "del",
          path: `${configMap}?uid=u-1&gracePeriodSeconds=0`,
          query: { propagationPolicy: "Foreground" },
        },
        known,
      )?.writes,
    ).toEqual([
      {
        method: "DELETE",
        path: configMap,
        query: { uid: "u-1", gracePeriodSeconds: "0", propagationPolicy: "Foreground" },
        options: { propagationPolicy: "Foreground", gracePeriodSeconds: 0, preconditions: { uid: "u-1" } },
      },
    ]);
  });

  it("keeps the selectors of a collection delete, and names them", () => {
    const change = changeOfApiWrite(
      {
        method: "del",
        path: "/api/v1/namespaces/a/configmaps?labelSelector=app%3Dweb",
        query: { fieldSelector: "x=y" },
      },
      known,
    );

    expect(change).toMatchObject({
      action: "delete",
      summary: "Delete ConfigMap a/* with app=web and x=y",
      writes: [
        {
          method: "DELETE",
          path: "/api/v1/namespaces/a/configmaps",
          query: { labelSelector: "app=web", fieldSelector: "x=y" },
          collection: true,
        },
      ],
    });
    expect(change?.objectPath).toBeUndefined();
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
