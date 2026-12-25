/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { describeTarget } from "../common/change-record";

import type { KubeApiResource } from "../../../common/rbac";
import type { ChangeAction, ChangeTarget } from "../common/change-record";
import type { ChangeDeleteOptions, ChangeRequest, ChangeWrite, PatchType } from "./change-pipeline";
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

type Query = Record<string, unknown>;

/** The query of a write: the one in its path, and the one given next to it. */
const queryOf = (write: ApiWrite): Query => {
  const inPath: Query = {};

  for (const [key, value] of new URLSearchParams(write.path.split("?")[1] ?? "")) {
    inPath[key] = key in inPath ? [inPath[key], value].flat() : value;
  }

  return { ...inPath, ...write.query };
};

const isGiven = (value: unknown) =>
  value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);

const bodyOf = (write: ApiWrite) =>
  write.data && typeof write.data === "object" ? (write.data as RawObject) : undefined;

/**
 * Whether the caller asks for a dry run, where the API server looks for it: the query, the
 * DeleteOptions a DELETE has as its body, or the ones in an Eviction. A `dryRun` in any other body
 * is a field of the object: that write is made.
 */
const asksForDryRun = (write: ApiWrite) =>
  isGiven(queryOf(write).dryRun) ||
  (write.method === "del" && isGiven(bodyOf(write)?.dryRun)) ||
  (write.method === "post" &&
    parseApiPath(write.path)?.subresource === "eviction" &&
    isGiven(bodyOf(write)?.deleteOptions?.dryRun));

/**
 * The body to send for a write that goes to the API server as it is. A DELETE that asks for a dry
 * run in its query alone, and has a body, gets it in the body too: the API server reads only the
 * body then, and would delete the object. It honours the query for every other write, an Eviction
 * with DeleteOptions included.
 */
export const bodyOfDirectWrite = (write: ApiWrite): unknown => {
  const body = bodyOf(write);
  const { dryRun } = queryOf(write);

  // The caller's own value, not "All": the API server refuses one that it does not know.
  return write.method === "del" && body && isGiven(dryRun) && !isGiven(body.dryRun)
    ? { ...body, dryRun: [dryRun].flat().map(String) }
    : write.data;
};

/**
 * The DeleteOptions of a DELETE. The API server takes them from the body, or from the query of a
 * DELETE without one. The pipeline always sends a body, so what the query says goes into it. The
 * body wins: `KubeApi.delete` has a default propagationPolicy in its query.
 */
const deleteOptionsOf = (write: ApiWrite, query: Query): ChangeDeleteOptions => {
  const body = bodyOf(write);
  const options: Record<string, unknown> = {};

  if (isGiven(query.propagationPolicy) && !isGiven(body?.orphanDependents)) {
    options.propagationPolicy = String(query.propagationPolicy);
  }

  if (isGiven(query.gracePeriodSeconds)) {
    options.gracePeriodSeconds = Number(query.gracePeriodSeconds);
  }

  if (isGiven(query.orphanDependents) && !isGiven(body?.propagationPolicy)) {
    options.orphanDependents = String(query.orphanDependents) === "true";
  }

  if (!body && (isGiven(query.uid) || isGiven(query.resourceVersion))) {
    options.preconditions = {
      ...(isGiven(query.uid) ? { uid: String(query.uid) } : {}),
      ...(isGiven(query.resourceVersion) ? { resourceVersion: String(query.resourceVersion) } : {}),
    };
  }

  return { ...options, ...Object.fromEntries(Object.entries(body ?? {}).filter(([, value]) => isGiven(value))) };
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const selectorLabel = (query: Query) => {
  const selectors = [query.labelSelector, query.fieldSelector].filter(Boolean).map(String);

  return selectors.length > 0 ? ` with ${selectors.join(" and ")}` : "";
};

/**
 * The change a write of the frame's own API makes, for one that did not come through the change
 * pipeline already: a store's update, a dialog's create, a subresource of a KubeApi. It gets a
 * generic summary; the pipeline asks only about a lock or a conflict. A dry run changes nothing and
 * is no change: the pipeline would make it one.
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
    asksForDryRun(write) ||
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
  // A DELETE of a list path deletes every object that its selectors match.
  const deletesCollection = write.method === "del" && parsed.name === undefined;
  const name = deletesCollection
    ? "*"
    : (parsed.name ?? String(body?.metadata?.name ?? body?.metadata?.generateName ?? ""));
  const namespace = parsed.namespace ?? (creates ? body?.metadata?.namespace : undefined);
  const target: ChangeTarget = { apiVersion, kind, ...(namespace ? { namespace } : {}), name };
  const label = describeTarget(target);
  const subresource = parsed.subresource;
  const query = queryOf(write);
  const deleteOptions = write.method === "del" ? deleteOptionsOf(write, query) : undefined;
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
      summary = `Delete ${label}${deletesCollection ? selectorLabel(query) : ""}`;
  }

  const deletion = (): ChangeWrite => ({
    method: "DELETE",
    path: write.path.split("?")[0],
    ...(Object.keys(query).length > 0 ? { query } : {}),
    options: deleteOptions,
    ...(deletesCollection ? { collection: true } : {}),
  });

  return {
    action,
    target,
    ...(creates || deletesCollection ? {} : { objectPath: parsed.objectPath }),
    summary,
    // What the caller sent is all the version it saw: a PUT's body carries it.
    ...(write.method === "put" && body?.metadata?.resourceVersion
      ? { seenResourceVersion: body.metadata.resourceVersion }
      : {}),
    // The caller's own version is a condition, not what it saw: the delete fails when it does not hold.
    ...(deleteOptions?.preconditions?.resourceVersion ? { noPrecondition: true } : {}),
    writes: [
      write.method === "post"
        ? { method: "POST", path: write.path, body: body ?? {} }
        : write.method === "put"
          ? { method: "PUT", path: write.path, body: body ?? {} }
          : write.method === "patch"
            ? { method: "PATCH", path: write.path, patchType: patchTypeOf(write.contentType), body }
            : deletion(),
    ],
  };
};
