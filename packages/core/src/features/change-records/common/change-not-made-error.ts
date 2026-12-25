/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import type { ChangeOutcome } from "./change-record";

/** Why a write through the frame's API was not made, for the caller's own error handling. */
export class ChangeNotMadeError extends Error {
  constructor(
    message: string,
    /** "cancelled" when the user said no to it, about a lock say: that is no failure. */
    readonly result: ChangeOutcome["result"],
  ) {
    super(message);
  }
}
