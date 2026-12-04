/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getGlobalOverride } from "@freelensapp/test-utils";
import { getErrorMessage } from "../../../common/utils/get-error-message";
import apiKubeInjectable from "../../../renderer/k8s/api-kube.injectable";
import apiKubePatchInjectable from "../../../renderer/k8s/api-kube-patch.injectable";
import { patchContentTypes } from "./change-pipeline";
import runChangeInjectable from "./run-change.injectable";

import type { ChangeRecord } from "../common/change-record";
import type { ChangeRunResult } from "./change-pipeline";
import type { RunChange } from "./run-change.injectable";

/**
 * Unit tests of the views fake the frame's API: a change of a view makes its writes there as they
 * are, without a dry run, a lock or a record. The pipeline has tests of its own.
 */
export default getGlobalOverride(
  runChangeInjectable,
  (di): RunChange =>
    async (request) => {
      const apiKube = di.inject(apiKubeInjectable);
      let result: unknown;

      try {
        for (const write of request.writes) {
          const answer =
            write.method === "PATCH"
              ? await di.inject(apiKubePatchInjectable)(
                  write.path,
                  { data: write.body as never },
                  { headers: { "content-type": patchContentTypes[write.patchType] } },
                )
              : write.method === "PUT"
                ? await apiKube.put(write.path, { data: write.body as never })
                : write.method === "POST"
                  ? await apiKube.post(write.path, { data: write.body as never })
                  : write.method === "DELETE"
                    ? await apiKube.del(write.path, {
                        query: { propagationPolicy: write.options?.propagationPolicy },
                        data: write.options as never,
                      })
                    : await write.perform(false);

          result ??= answer;
        }
      } catch (error) {
        return {
          outcome: { result: "failed", message: getErrorMessage(error) },
          record: undefined as never,
          prepared: undefined as never,
        };
      }

      const record = { id: "test", target: request.target, summary: request.summary } as ChangeRecord;

      return { outcome: { result: "succeeded" }, record, prepared: {} as never, result } as ChangeRunResult;
    },
);
