/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { showInfoNotificationInjectable } from "@freelensapp/notifications";
import { getInjectable } from "@ogre-tools/injectable";
import { ChangeNotMadeError } from "../../../features/change-records/common/change-not-made-error";

/** What became of one item: "cancelled" when the user said no to it, for a lock on it say. */
export type RemovalResult = "removed" | "kept" | "cancelled";

/**
 * Removes the selected items one after the other. It stops before the next one when the signal
 * aborts, which is what Cancel in the confirmation does, or when the user says no to one of them.
 * The user then hears how many were removed. An item that fails does not stop the others: the first
 * error is thrown at the end.
 */
export type RemoveOneByOne = <Item>(
  items: readonly Item[],
  remove: (item: Item) => Promise<RemovalResult>,
  signal?: AbortSignal,
) => Promise<void>;

const removeOneByOneInjectable = getInjectable({
  id: "remove-one-by-one",
  instantiate: (di): RemoveOneByOne => {
    const showInfo = di.inject(showInfoNotificationInjectable);

    return async (items, remove, signal) => {
      const errors: unknown[] = [];
      let removed = 0;
      let isCancelled = false;

      for (const item of items) {
        if (signal?.aborted || isCancelled) {
          break;
        }

        try {
          const result = await remove(item);

          if (result === "removed") removed++;

          isCancelled = result === "cancelled";
        } catch (error) {
          isCancelled = error instanceof ChangeNotMadeError && error.result === "cancelled";

          if (!isCancelled) errors.push(error);
        }
      }

      // The user who says no to the only item knows what became of it.
      if (signal?.aborted || (isCancelled && items.length > 1)) {
        showInfo(
          `Cancelled: ${removed} of ${items.length} deleted.${removed < items.length ? " The rest is still selected." : ""}`,
        );
      }

      if (errors.length > 0) {
        throw errors[0];
      }
    };
  },
});

export default removeOneByOneInjectable;
