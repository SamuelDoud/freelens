/**
 * Copyright (c) Freelens Authors. All rights reserved.
 * Licensed under MIT License. See LICENSE in root directory for more information.
 */

import { clusterFrameChildComponentInjectionToken } from "@freelensapp/react-application";
import { getInjectable } from "@ogre-tools/injectable";
import { computed } from "mobx";
import { LockDialog } from "./lock-dialog";

const lockDialogClusterFrameChildComponentInjectable = getInjectable({
  id: "change-lock-dialog-cluster-frame-child-component",
  instantiate: () => ({
    id: "change-lock-dialog",
    shouldRender: computed(() => true),
    Component: LockDialog,
  }),
  injectionToken: clusterFrameChildComponentInjectionToken,
});

export default lockDialogClusterFrameChildComponentInjectable;
