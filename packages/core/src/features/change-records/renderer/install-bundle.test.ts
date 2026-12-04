/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describe, expect, it } from "vitest";
import { installBundleObjects, installChange } from "./install-bundle";

describe("the install bundle", () => {
  it("defines a namespaced ChangeRecord kind, and roles the built-in view and edit roles aggregate", () => {
    const objects = installBundleObjects();
    const definition = objects.find((object) => object.kind === "CustomResourceDefinition");
    const roles = objects.filter((object) => object.kind === "ClusterRole");

    expect(definition).toMatchObject({
      metadata: { name: "changerecords.freelens.app" },
      spec: { group: "freelens.app", scope: "Namespaced", names: { kind: "ChangeRecord" } },
    });
    expect(definition?.spec.versions.map((version: { name: string }) => version.name)).toEqual(["v1alpha1"]);
    expect(
      roles.find((role) => role.metadata.labels["rbac.authorization.k8s.io/aggregate-to-view"] === "true")?.rules[0],
    ).toEqual({ apiGroups: ["freelens.app"], resources: ["changerecords"], verbs: ["get", "list", "watch"] });
    expect(
      roles.find((role) => role.metadata.name === "freelens-change-records-edit")?.metadata.labels[
        "rbac.authorization.k8s.io/aggregate-to-edit"
      ],
    ).toBe("true");
  });

  it("applies every object of it with server-side apply, at its own path", () => {
    expect(installChange().writes.map((write) => (write.method === "PATCH" ? write.path : ""))).toEqual([
      "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/changerecords.freelens.app",
      "/apis/rbac.authorization.k8s.io/v1/clusterroles/freelens-change-records-view",
      "/apis/rbac.authorization.k8s.io/v1/clusterroles/freelens-change-records-edit",
      "/api/v1/namespaces/kube-public/configmaps/freelens-change-records",
      "/apis/rbac.authorization.k8s.io/v1/namespaces/kube-public/roles/freelens-change-records-settings",
      "/apis/rbac.authorization.k8s.io/v1/namespaces/kube-public/rolebindings/freelens-change-records-settings",
    ]);
    expect(installChange().noPrecondition).toBe(true);
  });
});
