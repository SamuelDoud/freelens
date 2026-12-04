/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeTarget } from "../common/change-record";

import type { KubeApiResource } from "../../../common/rbac";
import type { ChangeAction, ChangeTarget } from "../common/change-record";
import type { ChangeRequest, PatchType } from "./change-pipeline";
import type { RawObject } from "./kube-access";

export type ApiWriteMethod = "post" | "put" | "patch" | "del";

export interface ApiWrite {
  readonly method: ApiWriteMethod;
  readonly path: string;
  readonly data?: unknown;
  readonly query?: Record<string, unknown>;
  readonly contentType?: string;
}

interface ParsedPath {
  readonly group: string;
  readonly version: string;
  readonly namespace?: string;
  readonly plural: string;
  readonly name?: string;
  readonly subresource?: string;
  /** The path of the object, without the subresource; the collection for a create. */
  readonly objectPath: string;
}

/** "/apis/apps/v1/namespaces/a/deployments/web/scale" into its parts. */
export const parseApiPath = (path: string): ParsedPath | undefined => {
  const [pathname] = path.split("?");
  const parts = pathname.split("/").filter(Boolean);
  let index: number;
  let group = "";
  let version: string;

  if (parts[0] === "api") {
    version = parts[1];
    index = 2;
  } else if (parts[0] === "apis") {
    group = parts[1];
    version = parts[2];
    index = 3;
  } else {
    return undefined;
  }

  let namespace: string | undefined;

  // A namespace's own path, /api/v1/namespaces/a, is the Namespace a; anything below it is in it.
  if (parts[index] === "namespaces" && parts.length > index + 2) {
    namespace = decodeURIComponent(parts[index + 1]);
    index += 2;
  }

  const plural = parts[index];
  const name = parts[index + 1] === undefined ? undefined : decodeURIComponent(parts[index + 1]);
  const subresource = parts[index + 2];

  if (!plural || !version) {
    return undefined;
  }

  return {
    group,
    version,
    namespace,
    plural,
    name,
    subresource,
    objectPath: `/${parts.slice(0, name === undefined ? index + 1 : index + 2).join("/")}`,
  };
};

const patchTypeOf = (contentType: string | undefined): PatchType => {
  if (contentType?.includes("json-patch")) return "json";
  if (contentType?.includes("strategic")) return "strategic";
  if (contentType?.includes("apply-patch")) return "apply";

  return "merge";
};

const reviewGroups = new Set(["authorization.k8s.io", "authentication.k8s.io"]);
const notChangingSubresources = new Set(["proxy", "exec", "attach", "portforward", "log", "token"]);

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The change a write of the frame's own API makes, for one that did not come through the change
 * pipeline already: a store's update, a dialog's create, a subresource of a KubeApi. It gets a
 * generic summary; the pipeline asks only about a lock or a conflict.
 */
export const changeOfApiWrite = (
  write: ApiWrite,
  knownResources: readonly KubeApiResource[],
): ChangeRequest | undefined => {
  const parsed = parseApiPath(write.path);

  // A review asks a question and changes nothing; a proxy, exec or token request is no change of an object.
  if (
    !parsed ||
    reviewGroups.has(parsed.group) ||
    (parsed.subresource !== undefined && notChangingSubresources.has(parsed.subresource))
  ) {
    return undefined;
  }

  const body = (write.data ?? undefined) as RawObject | undefined;
  const apiVersion = parsed.group ? `${parsed.group}/${parsed.version}` : parsed.version;
  const resource = knownResources.find((known) => known.apiName === parsed.plural && known.group === parsed.group);
  const creates = write.method === "post" && parsed.name === undefined;
  const kind =
    (creates || write.method === "put") && typeof body?.kind === "string" && !parsed.subresource
      ? body.kind
      : (resource?.kind ?? capitalize(parsed.plural));
  const name = parsed.name ?? String(body?.metadata?.name ?? body?.metadata?.generateName ?? "");
  const namespace = parsed.namespace ?? (creates ? body?.metadata?.namespace : undefined);
  const target: ChangeTarget = { apiVersion, kind, ...(namespace ? { namespace } : {}), name };
  const label = describeTarget(target);
  const subresource = parsed.subresource;
  let action: ChangeAction;
  let summary: string;

  switch (write.method) {
    case "post":
      action = subresource === "eviction" ? "delete" : "create";
      summary = subresource === "eviction" ? `Evict ${label}` : `Create ${label}`;
      break;
    case "put":
      action = "edit";
      summary = `Update ${label}${subresource ? ` (${subresource})` : ""}`;
      break;
    case "patch":
      action = subresource === "scale" ? "scale" : "patch";
      summary =
        subresource === "scale" && typeof body?.spec?.replicas === "number"
          ? `Scale ${label} to ${body.spec.replicas} replica${body.spec.replicas === 1 ? "" : "s"}`
          : `Patch ${label}${subresource ? ` (${subresource})` : ""}`;
      break;
    default:
      action = "delete";
      summary = `Delete ${label}`;
  }

  const query = write.query ?? {};
  const deleteOptions = (body ?? {}) as RawObject;

  return {
    action,
    target,
    ...(creates ? {} : { objectPath: parsed.objectPath }),
    summary,
    // What the caller sent is all the version it saw: a PUT's body carries it.
    ...(write.method === "put" && body?.metadata?.resourceVersion
      ? { seenResourceVersion: body.metadata.resourceVersion }
      : {}),
    writes: [
      write.method === "post"
        ? { method: "POST", path: write.path, body: body ?? {} }
        : write.method === "put"
          ? { method: "PUT", path: write.path, body: body ?? {} }
          : write.method === "patch"
            ? { method: "PATCH", path: write.path, patchType: patchTypeOf(write.contentType), body }
            : {
                method: "DELETE",
                path: write.path,
                options: {
                  ...(typeof (query.propagationPolicy ?? deleteOptions.propagationPolicy) === "string"
                    ? { propagationPolicy: String(query.propagationPolicy ?? deleteOptions.propagationPolicy) }
                    : {}),
                  ...(typeof deleteOptions.gracePeriodSeconds === "number"
                    ? { gracePeriodSeconds: deleteOptions.gracePeriodSeconds }
                    : {}),
                },
              },
    ],
  };
};
