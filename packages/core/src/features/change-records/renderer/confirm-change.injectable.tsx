/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import confirmInjectable from "../../../renderer/components/confirm-dialog/confirm.injectable";
import { ChangePreview } from "./change-preview";

import type { StrictReactNode } from "@freelensapp/utilities";

import type { ConfirmChange } from "./change-pipeline";

export interface ChangeConfirmation {
  /** What the confirmation said before it showed the dry run, "Delete Pod a/b?". */
  readonly message?: StrictReactNode;
  readonly labelOk?: StrictReactNode;
}

/**
 * The confirmation of a change: its own message, then the change's preview. A change the dry run
 * denied cannot be confirmed, as the API server would refuse it.
 */
export type ConfirmChangeWith = (confirmation?: ChangeConfirmation) => ConfirmChange;

const confirmChangeInjectable = getInjectable({
  id: "confirm-change",
  instantiate: (di): ConfirmChangeWith => {
    const confirm = di.inject(confirmInjectable);

    return (confirmation = {}) =>
      (prepared) => {
        const asksAboutOthers = prepared.locks.length > 0 || prepared.conflict !== undefined;

        return confirm({
          message: (
            <div>
              {confirmation.message ?? <p>{prepared.request.summary}?</p>}
              <ChangePreview prepared={prepared} />
            </div>
          ),
          labelOk: asksAboutOthers ? "Proceed anyway" : (confirmation.labelOk ?? "Apply"),
          okButtonProps: {
            disabled: prepared.dryRun.result === "denied",
            "data-testid": "change-confirm-ok",
          } as never,
        });
      };
  },
});

export default confirmChangeInjectable;
