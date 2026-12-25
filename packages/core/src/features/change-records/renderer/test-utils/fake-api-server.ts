/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeRequestError } from "../kube-access";

import type { KubeAccess, KubeRequest, RawObject } from "../kube-access";

/**
 * As the API server does: a DELETE with a body, even an empty one, takes its options from there and
 * ignores the ones in the query. Any other `dryRun` than "All" is refused, not taken as none.
 */
const deleteOptionsOf = ({ body, query }: KubeRequest): RawObject =>
  (body as RawObject | undefined) ?? {
    ...query,
    dryRun: query?.dryRun === undefined ? undefined : [query.dryRun],
    preconditions: { uid: query?.uid, resourceVersion: query?.resourceVersion },
  };

const isDryRun = (request: KubeRequest) => {
  const values: unknown[] =
    (request.method === "DELETE" ? deleteOptionsOf(request).dryRun : request.query?.dryRun && [request.query.dryRun]) ??
    [];

  if (values.some((value) => value !== "All")) {
    throw new KubeRequestError(`dryRun: Unsupported value: ${JSON.stringify(values)}`, 422, "Invalid");
  }

  return values.length > 0;
};

/** ".../namespaces/shop/configmaps", without the name of an object. */
const isListPath = (path: string) => path.split("/namespaces/")[1]?.split("/").length === 2;

/**
 * Enough of an API server for the change pipeline's tests: objects by path, resourceVersions and
 * their preconditions, merge and JSON patches, dry runs, and an admission hook that can deny.
 */
export const fakeApiServer = () => {
  const objects = new Map<string, RawObject>();
  const requests: KubeRequest[] = [];
  let version = 100;
  let admit: (request: KubeRequest, object: RawObject | undefined) => string | undefined = () => undefined;

  const store = (path: string, object: RawObject) => {
    const stored = structuredClone(object);

    stored.metadata = { ...(stored.metadata ?? {}), resourceVersion: String(++version) };
    objects.set(path, stored);

    return stored;
  };

  /** The objects of a list path that the label selector of a request matches; only `key=value` is known. */
  const listed = (request: KubeRequest) =>
    [...objects.entries()].filter(([path, object]) => {
      const labels = object.metadata?.labels ?? {};

      return (
        path.slice(0, path.lastIndexOf("/")) === request.path &&
        String(request.query?.labelSelector ?? "")
          .split(",")
          .filter(Boolean)
          .every((term) => labels[term.split("=")[0]] === term.split("=")[1])
      );
    });

  // The items of a list have no kind of their own.
  const listOf = (entries: [string, RawObject][]): RawObject => ({
    kind: `${entries[0]?.[1].kind ?? ""}List`,
    metadata: { resourceVersion: String(version) },
    items: entries.map(([, { kind: _kind, apiVersion: _apiVersion, ...item }]) => structuredClone(item)),
  });

  const checkPreconditions = (request: KubeRequest, object: RawObject) => {
    const { uid, resourceVersion } = deleteOptionsOf(request).preconditions ?? {};

    if (uid && uid !== object.metadata.uid) {
      throw new KubeRequestError(
        `Operation cannot be fulfilled: the UID in the precondition (${uid}) does not match the UID in record (${object.metadata.uid})`,
        409,
        "Conflict",
      );
    }

    if (resourceVersion && resourceVersion !== object.metadata.resourceVersion) throw conflict();
  };

  const conflict = () =>
    new KubeRequestError(
      "Operation cannot be fulfilled: the object has been modified; please apply your changes to the latest version and try again",
      409,
      "Conflict",
    );

  const mergePatch = (target: RawObject, patch: RawObject): RawObject => {
    const result: RawObject = { ...target };

    for (const [key, value] of Object.entries(patch)) {
      result[key] =
        value && typeof value === "object" && !Array.isArray(value)
          ? mergePatch(target[key] ?? {}, value as RawObject)
          : value;
    }

    return result;
  };

  const jsonPatch = (target: RawObject, operations: RawObject[]) => {
    const result = structuredClone(target);

    for (const operation of operations) {
      const keys = String(operation.path).split("/").slice(1);
      const last = keys.pop() as string;
      const parent = keys.reduce((node, key) => (node[key] ??= {}), result);

      parent[last] = operation.value;
    }

    return result;
  };

  const kube: KubeAccess = async (request) => {
    requests.push(request);

    const dryRun = isDryRun(request);
    const scale = request.path.endsWith("/scale");
    const path = scale ? request.path.slice(0, -"/scale".length) : request.path;
    const current = objects.get(path);

    switch (request.method) {
      case "GET": {
        if (request.path.endsWith("/leases") || request.path.endsWith("/v1/leases")) {
          const inNamespace = request.path.match(/^(.*\/namespaces\/[^/]+\/leases)$/)?.[1];

          return {
            items: [...objects.entries()]
              .filter(([key]) => key.includes("/leases/") && (!inNamespace || key.startsWith(`${inNamespace}/`)))
              .map(([, object]) => object),
          };
        }

        if (!current && isListPath(request.path)) return listOf(listed(request));

        if (!current) throw new KubeRequestError("not found", 404, "NotFound");

        return scale
          ? { kind: "Scale", metadata: current.metadata, spec: { replicas: current.spec?.replicas } }
          : structuredClone(current);
      }
      case "POST": {
        const body = request.body as RawObject;
        const created = `${request.path}/${body.metadata?.name}`;

        if (objects.has(created)) throw new KubeRequestError("already exists", 409, "AlreadyExists");

        const denial = admit(request, body);

        if (denial) throw new KubeRequestError(denial, 422, "Invalid");

        return dryRun ? body : store(created, body);
      }
      case "PUT":
      case "PATCH": {
        if (!current) throw new KubeRequestError("not found", 404, "NotFound");

        const body = request.body as RawObject;
        const patched: RawObject =
          request.method === "PUT"
            ? body
            : Array.isArray(body)
              ? jsonPatch(current, body)
              : scale
                ? mergePatch(current, { ...body, spec: { replicas: body.spec?.replicas } })
                : mergePatch(current, body);
        const precondition = patched.metadata?.resourceVersion;

        if (precondition && precondition !== current.metadata.resourceVersion) throw conflict();

        const denial = admit(request, patched);

        if (denial) throw new KubeRequestError(denial, 422, "Invalid");

        return dryRun ? patched : store(path, patched);
      }
      case "DELETE": {
        // A DELETE of a list path: the preconditions are checked on each object.
        if (!current && isListPath(request.path)) {
          const entries = listed(request);
          const answer = listOf(entries);

          for (const [key, object] of entries) {
            checkPreconditions(request, object);

            if (!dryRun) objects.delete(key);
          }

          return answer;
        }

        if (!current) throw new KubeRequestError("not found", 404, "NotFound");

        checkPreconditions(request, current);

        const denial = admit(request, current);

        if (denial) throw new KubeRequestError(denial, 403, "Forbidden");

        if (!dryRun) objects.delete(path);

        return { kind: "Status", status: "Success" };
      }
    }
  };

  return {
    kube,
    objects,
    requests,
    /** Writes requests change; reads and dry runs do not. */
    writes: () => requests.filter((request) => request.method !== "GET" && !isDryRun(request)),
    put: store,
    /** Changes an object as someone else would, between a read and a write. */
    touch: (path: string, change: (object: RawObject) => RawObject) => store(path, change(objects.get(path) ?? {})),
    deny: (hook: typeof admit) => {
      admit = hook;
    },
  };
};
