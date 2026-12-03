/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showErrorNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import changePipelineInjectable from "./change-pipeline.injectable";
import confirmChangeInjectable from "./confirm-change.injectable";

import type { ChangeRequest, ChangeRunResult } from "./change-pipeline";
import type { ChangeConfirmation } from "./confirm-change.injectable";

export interface RunChangeOptions {
  /** The change's confirmation; without one the user is asked only about locks and conflicts. */
  readonly confirm?: ChangeConfirmation;
  /** Shows a failure as a notification; on by default. */
  readonly notify?: boolean;
}

/** Runs a change of the UI through the change pipeline. */
export type RunChange = (request: ChangeRequest, options?: RunChangeOptions) => Promise<ChangeRunResult>;

/** The error a failed change throws, for code that expects the write to throw. */
export class ChangeFailedError extends Error {
  constructor(readonly result: ChangeRunResult) {
    super(result.outcome.message ?? `The change ${result.outcome.result === "cancelled" ? "was cancelled" : "failed"}`);
  }
}

const runChangeInjectable = getInjectable({
  id: "run-change",
  instantiate: (di): RunChange => {
    const pipeline = di.inject(changePipelineInjectable);
    const confirmChange = di.inject(confirmChangeInjectable);
    const showError = di.inject(showErrorNotificationInjectable);

    return async (request, options = {}) => {
      const result = await pipeline.run(request, options.confirm ? confirmChange(options.confirm) : undefined);

      if ((options.notify ?? true) && (result.outcome.result === "failed" || result.outcome.result === "conflict")) {
        showError(`${request.summary}: ${result.outcome.message ?? result.outcome.result}`);
      }

      return result;
    };
  },
});

export default runChangeInjectable;
