/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { KubeObject } from "@freelensapp/kube-object";
import { getInjectable } from "@ogre-tools/injectable";
import { describeTarget } from "../../../features/change-records/common/change-record";
import { deleteChange, patchChange, targetOf } from "../../../features/change-records/renderer/requests";
import runChangeInjectable from "../../../features/change-records/renderer/run-change.injectable";

import type { ChangeRunResult } from "../../../features/change-records/renderer/change-pipeline";
import type { ChangeConfirmation } from "../../../features/change-records/renderer/confirm-change.injectable";

export type DeleteType = "delete" | "force_delete" | "force_finalize";

export interface KubeObjectDeleteService {
  /**
   * Deletes an object through the change pipeline. With a confirmation, the user confirms the
   * deletion with its dry run in front of them; without one, the user is asked only about a lock or
   * a conflict.
   */
  delete: (object: KubeObject, deleteType: DeleteType, confirmation?: ChangeConfirmation) => Promise<ChangeRunResult>;
}

const kubeObjectDeleteServiceInjectable = getInjectable({
  id: "kube-object-delete-service",

  instantiate: (di): KubeObjectDeleteService => {
    const runChange = di.inject(runChangeInjectable);

    return {
      delete: async (object: KubeObject, deleteType: DeleteType, confirmation?: ChangeConfirmation) => {
        const target = describeTarget(targetOf(object));

        switch (deleteType) {
          case "delete":
            return runChange(deleteChange(object), { confirm: confirmation });

          case "force_delete":
            // No grace period: the API server removes the object without waiting for it to stop.
            return runChange(deleteChange(object, { gracePeriodSeconds: 0, summary: `Force delete ${target}` }), {
              confirm: confirmation,
            });

          case "force_finalize":
            // An object stuck terminating on its finalizers goes once they are emptied.
            return runChange(
              patchChange(object, { metadata: { finalizers: [] } }, "merge", {
                action: "patch",
                summary: `Remove the finalizers of ${target}`,
              }),
              { confirm: confirmation },
            );

          default:
            throw new Error(`Unknown delete type: ${deleteType}`);
        }
      },
    };
  },
});

export default kubeObjectDeleteServiceInjectable;
