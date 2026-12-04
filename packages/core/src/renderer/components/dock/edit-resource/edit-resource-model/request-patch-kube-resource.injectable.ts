/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Copyright (c) OpenLens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { parseKubeApi } from "@freelensapp/kube-api";
import { getInjectable } from "@ogre-tools/injectable";
import { describeTarget } from "../../../../../features/change-records/common/change-record";
import runChangeInjectable from "../../../../../features/change-records/renderer/run-change.injectable";

import type { KubeApiPatchType } from "@freelensapp/kube-api";
import type { RawKubeObject } from "@freelensapp/kube-object";
import type { AsyncResult } from "@freelensapp/utilities";

import type { JsonPatch } from "../../../../../common/k8s-api/kube-object.store";

export interface PatchKubeResourceOptions {
  strategy?: KubeApiPatchType;
  subResource?: string;
  /** The object as the user opened it: the write fails if it changed since, and the user is asked. */
  seen?: RawKubeObject;
}

export type RequestPatchKubeResource = (
  selfLink: string,
  patch: JsonPatch | Record<string, unknown>,
  options?: PatchKubeResourceOptions,
) => AsyncResult<{ name: string; kind: string; resourceVersion?: string }>;

/** Saves an edit through the change pipeline: locks, dry run, the version the user saw, a record. */
const requestPatchKubeResourceInjectable = getInjectable({
  id: "request-patch-kube-resource",
  instantiate: (di): RequestPatchKubeResource => {
    const runChange = di.inject(runChangeInjectable);

    return async (selfLink, patch, options = {}) => {
      const strategy = options.strategy ?? "json";
      const parsed = parseKubeApi(selfLink);
      const seen = options.seen;
      const target = {
        apiVersion: seen?.apiVersion ?? parsed?.apiVersionWithGroup ?? "",
        kind: seen?.kind ?? parsed?.resource ?? "",
        ...((seen?.metadata.namespace ?? parsed?.namespace)
          ? { namespace: seen?.metadata.namespace ?? parsed?.namespace }
          : {}),
        name: seen?.metadata.name ?? parsed?.name ?? "",
      };
      const result = await runChange(
        {
          action: options.subResource === "resize" ? "patch" : "edit",
          target,
          objectPath: selfLink,
          summary: `Edit ${describeTarget(target)}${options.subResource ? ` (${options.subResource})` : ""}`,
          seen,
          seenResourceVersion: seen?.metadata.resourceVersion,
          writes: [
            {
              method: "PATCH",
              path: options.subResource ? `${selfLink}/${options.subResource}` : selfLink,
              patchType: strategy,
              body: patch,
            },
          ],
        },
        { notify: false },
      );

      if (result.outcome.result !== "succeeded") {
        return {
          callWasSuccessful: false,
          error: result.outcome.message ?? `the change was ${result.outcome.result}`,
        };
      }

      return {
        callWasSuccessful: true,
        response: {
          name: result.result?.metadata?.name ?? target.name,
          kind: result.result?.kind ?? target.kind,
          resourceVersion: result.outcome.resourceVersion,
        },
      };
    };
  },
});

export default requestPatchKubeResourceInjectable;
