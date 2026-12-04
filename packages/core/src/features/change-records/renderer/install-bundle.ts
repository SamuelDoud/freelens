/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { loadAll } from "js-yaml";
import bundle from "../common/install-bundle.yaml?raw";
import { pathOf } from "./requests";

import type { ChangeRequest } from "./change-pipeline";
import type { RawObject } from "./kube-access";

/** The YAML that makes a cluster hold change records, as the user sees it before applying it. */
export const installBundleText: string = bundle;

const plurals: Record<string, string> = {
  CustomResourceDefinition: "customresourcedefinitions",
  ClusterRole: "clusterroles",
  ConfigMap: "configmaps",
  Role: "roles",
  RoleBinding: "rolebindings",
};

export const installBundleObjects = (): RawObject[] =>
  (loadAll(installBundleText) as RawObject[]).filter((object) => object && typeof object === "object");

/**
 * Applies the bundle with server-side apply, as the user: one change, tried in a dry run first,
 * whose target is the ChangeRecord kind.
 */
export const installChange = (): ChangeRequest => {
  const objects = installBundleObjects();
  const paths = objects.map((object) => pathOf(object as never, plurals[object.kind]));
  const [definition] = objects;

  return {
    action: "apply",
    target: { apiVersion: definition.apiVersion, kind: definition.kind, name: definition.metadata.name },
    objectPath: paths[0],
    summary: "Install change records in the cluster",
    noPrecondition: true,
    writes: objects.map((object, index) => ({ method: "PATCH", path: paths[index], patchType: "apply", body: object })),
  };
};
