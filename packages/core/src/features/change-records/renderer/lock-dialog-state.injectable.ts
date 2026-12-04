/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { getInjectable } from "@ogre-tools/injectable";
import { observable } from "mobx";

import type { LockTarget } from "../common/locks";

/** The object the Lock dialog is open for. */
const lockDialogStateInjectable = getInjectable({
  id: "change-lock-dialog-state",
  instantiate: () => observable.box<LockTarget | undefined>(undefined, { deep: false }),
});

export default lockDialogStateInjectable;
