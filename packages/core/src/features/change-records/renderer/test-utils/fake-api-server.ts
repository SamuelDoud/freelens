/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeRequestError } from "../kube-access";

import type { KubeAccess, KubeRequest, RawObject } from "../kube-access";

/** As the API server does: a DELETE with a body is a dry run only when its body says so, the query is ignored. */
const isDryRun = ({ method, body, query }: KubeRequest) =>
  method === "DELETE" && body ? Boolean((body as RawObject).dryRun?.includes("All")) : query?.dryRun === "All";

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
        if (!current) throw new KubeRequestError("not found", 404, "NotFound");

        const precondition = (request.body as RawObject | undefined)?.preconditions?.resourceVersion;

        if (precondition && precondition !== current.metadata.resourceVersion) throw conflict();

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
